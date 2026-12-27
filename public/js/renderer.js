// The Hunger 3D renderer: "Glass Dunes at Dusk", plus the burrower's blind view.
// Features: procedural instancing, procedural PBR textures, planar reflections on the
// glass pans, emissive bloom, ray-marched volumetric light through dust, color grading.
import { Exhaust, LIMIT } from './exhaust.js';
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { DualBloomPass } from './bloom.js';
import { MoodLUT } from './grade.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeLensDirt, makeSand, makeRock, makeHull, makeGlassNormal, makeGlow } from './textures.js';

// ---------------------------------------------------------------- noise helpers
function hash(x, y, z = 0) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
const sm = t => t * t * (3 - 2 * t);
function vnoise(x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = sm(x - x0), fy = sm(y - y0);
  const a = hash(x0, y0), b = hash(x0 + 1, y0), c = hash(x0, y0 + 1), d = hash(x0 + 1, y0 + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function vnoise3(x, y, z) {
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
  const fx = sm(x - x0), fy = sm(y - y0), fz = sm(z - z0);
  const l = (dx, dy, dz) => hash(x0 + dx, y0 + dy, z0 + dz);
  const lerp = (a, b, t) => a + (b - a) * t;
  return lerp(
    lerp(lerp(l(0, 0, 0), l(1, 0, 0), fx), lerp(l(0, 1, 0), l(1, 1, 0), fx), fy),
    lerp(lerp(l(0, 0, 1), l(1, 0, 1), fx), lerp(l(0, 1, 1), l(1, 1, 1), fx), fy), fz);
}
function fbm3(x, y, z, oct = 4) {
  let s = 0, a = 0.5, n = 0;
  for (let i = 0; i < oct; i++) { s += a * vnoise3(x, y, z); n += a; a *= 0.5; x *= 2; y *= 2; z *= 2; }
  return s / n;
}
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- look constants
const SUN_DIR = new THREE.Vector3(-0.5, 0.42, -0.76).normalize();   // direction *towards* the sun (mutated by last light)
const SUN_COLOR = new THREE.Color(1.0, 0.68, 0.42);
const SUN_DAY = SUN_DIR.clone(), SUN_DUSK = new THREE.Vector3(-0.58, 0.16, -0.8).normalize();
const SUN_COL_DAY = SUN_COLOR.clone(), SUN_COL_DUSK = new THREE.Color(1.0, 0.4, 0.18);

// ---------------------------------------------------------------- the blind look
// One uniform (0 = normal, 1 = burrower view) shared by every material that changes in
// the blind view, and the live sonar ripples (x, z, radius, intensity) they all draw.
const BLIND = { value: 0 };
const MAX_RIP = 32;
const RIPPLES = { value: Array.from({ length: MAX_RIP }, () => new THREE.Vector4()) };
// The hunter's senses (blind view only), painted straight onto the sand so they hug the dunes:
// your own worm (a glowing segmented body plus a heading chevron), your eruption reach,
// and the tremors of nearby prey.
const MAX_TREM = 8;
const ME = { value: new THREE.Vector4() };       // x, z, heading, eruption radius (w <= 0: no own worm)
const MEFX = { value: new THREE.Vector4() };     // hot (prey in range 0..1), windup progress 0..1, time, alpha
const TREM = { value: Array.from({ length: MAX_TREM }, () => new THREE.Vector4()) };   // x, z, s, alpha
const BODY = { value: Array.from({ length: 8 }, () => new THREE.Vector2()) };          // joints, head first
const RIPPLE_GLSL = `
  uniform float uBlind;
  uniform vec4 uRip[${MAX_RIP}];
  uniform vec4 uMe, uMeFx;
  uniform vec4 uTrem[${MAX_TREM}];
  uniform vec2 uBody[8];
  // sum of expanding wavefronts at p; fill = soft disc inside the young, loud ones
  float ripField(vec2 p, out float fill) {
    float s = 0.0; fill = 0.0;
    for (int i = 0; i < ${MAX_RIP}; i++) {
      vec4 r = uRip[i];
      if (r.w <= 0.0) continue;
      vec2 d2 = p - r.xy;
      if (abs(d2.x) > r.z + 40.0 || abs(d2.y) > r.z + 40.0) continue;
      float d = length(d2);
      float w = 3.2 + r.z * 0.055;
      float x = (d - r.z) / w;
      s += exp(-x * x) * r.w;
      fill += (1.0 - smoothstep(0.0, r.z + 1.0, d)) * r.w;
    }
    return s;
  }
  vec3 ripColor(float rf, float fill, float line) {
    // heat in the sand: amber fronts, white-hot where loud fronts overlap, brighter on contours
    return vec3(1.7, 0.62, 0.22) * rf * (0.55 + line * 2.2) + vec3(1.2, 1.1, 1.0) * rf * rf * 0.35
      + vec3(0.35, 0.09, 0.03) * fill * 0.08;
  }
  // crisp anti-aliased band |x| < w (x in world units)
  float hBand(float x, float w) { float fw = max(fwidth(x), 1e-3); return 1.0 - smoothstep(w, w + fw * 1.5, abs(x)); }
  float segD(vec2 p, vec2 a, vec2 b, out float h) {
    vec2 pa = p - a, ba = b - a;
    h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-3), 0.0, 1.0);
    return length(pa - ba * h);
  }
  vec3 huntOverlay(vec2 p) {
    vec3 c = vec3(0.0);
    float T = uMeFx.z;
    // prey tremors: a warm heartbeat blob with a small ring pushed out on every beat
    for (int i = 0; i < ${MAX_TREM}; i++) {
      vec4 t = uTrem[i];
      if (t.w <= 0.0) continue;
      vec2 d2 = p - t.xy;
      if (abs(d2.x) > 110.0 || abs(d2.y) > 110.0) continue;
      float d = length(d2), s = t.z;
      float ph = fract(T * (1.1 + s * 1.3) + float(i) * 0.37);
      float beat = exp(-ph * 10.0) + 0.7 * exp(-abs(ph - 0.2) * 16.0);       // lub-dub
      float core = 11.0 + 9.0 * s;
      float blob = exp(-d * d / (core * core)) * (0.5 + 0.8 * beat);
      float blob2 = exp(-d * d / (core * core * 6.0)) * 0.25;
      float rr = 8.0 + ph * (42.0 + 40.0 * s);
      float ring = hBand(d - rr, 1.6 + 1.6 * s) * (1.0 - ph) * (1.0 - ph);
      c += vec3(1.9, 0.26, 0.2) * ((blob + blob2) * (0.5 + 0.55 * s) + ring * (0.5 + 0.7 * s)) * t.w;
    }
    float A = uMeFx.w;
    if (uMe.w <= 0.0 || A <= 0.001) return c;
    vec2 dm = p - uMe.xy;
    float dist = length(dm), R = uMe.w;
    if (dist > max(R + 30.0, 150.0)) return c;
    float hot = uMeFx.x, wp = uMeFx.y;
    // ---- eruption reach: dashed teal normally, hot pulsing orange with prey inside
    float ang = atan(dm.y, dm.x);
    float dash = step(0.42, fract(ang * 4.456 - T * 0.25));             // 28 dashes, slowly turning
    float pulse = 0.5 + 0.5 * sin(T * 15.0);
    float edge = dist - R;
    vec3 teal = vec3(0.25, 1.1, 1.25);
    vec3 hotC = vec3(2.4, 0.62, 0.12);
    float lnCool = hBand(edge, 1.4) * dash;
    float lnHot = hBand(edge, 1.8 + 1.6 * pulse);
    float inside = 1.0 - smoothstep(R - 1.0, R + 1.0, dist);
    vec3 ring = teal * (lnCool * 0.9 + inside * 0.025) * (1.0 - hot)
      + hotC * (lnHot * (0.75 + 0.6 * pulse) + inside * (0.012 + 0.03 * pulse) + hBand(edge + 8.0, 1.0) * 0.45 * pulse) * hot;
    // where the prey is: a warm arc on the ring towards each tremor
    for (int i = 0; i < ${MAX_TREM}; i++) {
      vec4 t = uTrem[i];
      if (t.w <= 0.0) continue;
      vec2 tv = t.xy - uMe.xy;
      float tl = length(tv);
      if (tl < 1.0) continue;
      float ca = dot(dm / max(dist, 1e-3), tv / tl);
      ring += vec3(1.8, 0.32, 0.2) * smoothstep(0.965, 0.995, ca) * hBand(edge, 2.6) * t.w * (0.4 + 0.8 * t.z) * (tl > R ? 1.0 : 0.3) * (1.0 - 0.6 * hot);
    }
    // windup: the ring closes in to the centre and fills behind it
    if (wp > 0.0) {
      float rc = R * (1.0 - wp);
      ring += vec3(2.2, 1.3, 0.8) * hBand(dist - rc, 2.2) + hotC * 0.07 * (smoothstep(rc - 2.0, rc + 2.0, dist) * inside);
    }
    c += ring * A;
    // ---- own worm: a segmented, glowing body along the path, a bright head and a chevron ahead
    float bd = 1e5, bt = 0.0;
    for (int i = 0; i < 7; i++) {
      float h; float dd = segD(p, uBody[i], uBody[i + 1], h);
      float tt = (float(i) + h) / 7.0;
      float sd = dd - mix(14.0, 4.5, tt);
      if (sd < bd) { bd = sd; bt = tt; }
    }
    float rib = 0.72 + 0.28 * cos(bt * 7.0 * 6.2831);
    float body = 1.0 - smoothstep(-1.2, 1.2, bd);
    float halo = exp(-max(bd, 0.0) / 7.0) * 0.3 + exp(-max(bd, 0.0) / 26.0) * 0.08;
    vec3 ice = vec3(0.35, 1.25, 1.55);
    vec3 bodyC = mix(vec3(1.2, 1.75, 1.9), ice * 0.7, smoothstep(0.0, 0.45, bt)) * rib;
    c += (bodyC * body + ice * halo * (1.0 - body)) * A;
    vec2 f = vec2(cos(uMe.z), sin(uMe.z));
    float u = dot(dm, f), v = abs(dm.x * f.y - dm.y * f.x);
    float flow = fract(T * 1.6);
    for (int k = 0; k < 2; k++) {
      float ap = 36.0 + float(k) * 15.0 + flow * 5.0;
      float hh; float cd = segD(vec2(u, v), vec2(ap, 0.0), vec2(ap - 12.0, 13.0), hh);
      float a = k == 0 ? 1.0 : 0.5;
      c += vec3(2.0, 2.2, 2.2) * hBand(cd, 2.0) * a * A;
    }
    return c;
  }`;
// terrain in the blind view: dark relief, crisp contour lines every 3 units, ripples and senses on top
const BLIND_TERRAIN_GLSL = `
  vec3 blindTerrain(vec3 lit, vec3 wp, float fused, vec3 nW) {
    // hillshade from a fixed light, so the relief reads without a sun
    float hs = clamp(dot(nW, normalize(vec3(-0.45, 0.8, -0.4))), 0.0, 1.0);
    hs = hs * hs;
    vec3 base = vec3(0.006, 0.009, 0.016) + vec3(0.03, 0.045, 0.07) * hs;
    float c = wp.y / 3.0;
    float fw = max(fwidth(c), 1e-4);
    float line = 1.0 - clamp(abs(fract(c + 0.5) - 0.5) / (fw * 1.1), 0.0, 1.0);
    float c5 = c / 5.0, fw5 = max(fwidth(c5), 1e-4);
    float major = 1.0 - clamp(abs(fract(c5 + 0.5) - 0.5) / (fw5 * 1.5), 0.0, 1.0);
    float keep = (1.0 - smoothstep(0.35, 0.85, fw)) * fused;    // fade where lines crowd and on the glass lips
    line *= keep; major *= keep;
    vec3 col = base + vec3(0.016, 0.06, 0.07) * line * (0.6 + 0.6 * hs) + vec3(0.035, 0.15, 0.175) * major;
    float fill; float rf = ripField(wp.xz, fill);
    col += ripColor(rf, fill, max(line, major));
    col += huntOverlay(wp.xz);
    return col;
  }`;
// glass pans: per-pan radius scale (cracking in last light), jagged broken edge, hot cracks
const MAX_PANS = 8;
const PAN_S = { value: new Array(MAX_PANS).fill(1) };
const CRACK = { value: 0 };
const PAN_GLSL = `
  uniform float uCrack;
  varying float vS; varying vec2 vPan;
  float pH(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec2 pH2(vec2 p){ return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5453); }
  // distance to the nearest voronoi cell border (crack lines)
  float crackLines(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    float d1 = 8.0, d2 = 8.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = pH2(i + g);
      float d = length(g + o - f);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
    return d2 - d1;
  }
  // returns the edge coordinate against the CURRENT radius; discards the lost outer glass
  float panEdge(float edge, vec3 wp) {
    float e = edge / vS;
    float jag = (pH(floor(wp.xz / 9.0)) * 0.6 + pH(floor(wp.xz / 23.0)) * 0.4) * 0.05 * uCrack;
    if (e > 1.0 - jag) discard;
    return e;
  }
  vec3 panCrack(vec3 c, float e, vec3 wp) {
    if (uCrack <= 0.001) return c;
    float band = smoothstep(0.72, 0.97, e);
    float cl = crackLines(wp.xz / 16.0);
    float line = smoothstep(0.06, 0.0, cl) * band;
    c = mix(c, c * 0.35 + vec3(0.03, 0.02, 0.02), band * uCrack * 0.7);   // crazed, dull glass
    c += vec3(5.0, 1.3, 0.3) * line * uCrack * (0.7 + 0.3 * sin(uTime * 3.0 + wp.x * 0.05));
    return c;
  }
  // Amber light breaks into short streaks on the cobalt glass. Reuse
  // the existing surface normal and wake instead of sampling another map.
  vec3 panSunset(vec3 c, float e, vec2 slope) {
    vec2 p = vPan / vS;
    float h = p.y - 0.22 * p.x + slope.y * 0.09;
    float band = 1.0 - smoothstep(0.0, 0.45, abs(h - 0.12));
    float beam = 1.0 - smoothstep(0.0, 0.44, abs(p.x + 0.32 + slope.x * 0.15));
    float streak = smoothstep(0.65, 1.0, sin(h * 178.0 + slope.x * 4.0));
    vec3 tint = vec3(0.0, 0.036, 0.074) * (1.0 + p.y);
    tint += vec3(0.17, 0.052, 0.018) * band;
    tint += vec3(0.78, 0.34, 0.09) * beam * beam * band * (0.32 + streak);
    float shore = smoothstep(0.45, 0.94, e);
    return c + (tint + vec3(0.0, 0.12, 0.13) * shore * shore) * (1.0 - uCrack);
  }
  vec3 panBlind(vec3 c, float e, vec3 wp) {
    if (uBlind <= 0.001) return c;
    // a dark no-go disc: faint diagonal hatching and a dull red rim
    float hatch = smoothstep(0.42, 0.5, abs(fract((wp.x + wp.z) / 26.0) - 0.5));
    vec3 b = vec3(0.004, 0.005, 0.009) + vec3(0.03, 0.012, 0.012) * hatch;
    b += vec3(0.5, 0.1, 0.06) * smoothstep(0.9, 1.0, e) * 0.6;
    float fill; float rf = ripField(wp.xz, fill);
    b += ripColor(rf, fill, 0.0) * 0.6 + huntOverlay(wp.xz);
    return mix(c, b, uBlind);
  }`;
const MARGIN = 1100;          // terrain beyond the arena edge
const CAM_OFFSET = new THREE.Vector3(0, 540, 380);
export const GROUND_SCALE_Y = CAM_OFFSET.y / CAM_OFFSET.length();
// Both engine ribbons share one dynamic mesh and a fixed index buffer.
function engineRibbons() {
  const path = new Exhaust(), geometry = new THREE.BufferGeometry();
  const positions = new THREE.BufferAttribute(new Float32Array(LIMIT * 12), 3).setUsage(THREE.DynamicDrawUsage);
  const colors = new THREE.BufferAttribute(new Float32Array(LIMIT * 12), 3).setUsage(THREE.DynamicDrawUsage);
  const indices = [];
  for (let i = 0; i < (LIMIT - 1) * 4; i += 2) indices.push(i, i + 1, i + 4, i + 4, i + 1, i + 5);
  geometry.setIndex(indices);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('color', colors);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    transparent: true, vertexColors: true, depthWrite: false, side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending, fog: false,
  }));
  mesh.material.forceSinglePass = true;
  mesh.visible = mesh.frustumCulled = false;
  function station(i, side, x, z, p, light) {
    const width = 0.5 + light * 2.4;
    for (let j = 0; j < 2; j++) {
      const n = 4 * i + side + 1 + j, offset = j ? width : -width;
      positions.setXYZ(n, x - p.dy * offset, p.h, z + p.dx * offset);
      colors.setXYZ(n, light * 0.18, light * 1.55, light * 2.2);
    }
  }
  return { mesh, update(p, time, height) {
    path.sample(p, time, height);
    mesh.visible = path.points.length > 1;
    if (!mesh.visible) return;
    path.trace(time, station);
    geometry.setDrawRange(0, (path.points.length - 1) * 12);
    positions.needsUpdate = colors.needsUpdate = true;
  } };
}

const SKIM_R = 18;            // skimmers are one fixed size now
const WORM_R = 46;            // burrower body radius (visual)
const ERUPT_R = 92;           // must match C.ERUPT_RADIUS on the server
const WINDUP = 0.44;          // must match C.ERUPT_WINDUP on the server

// Shader chunk: world-space triplanar texturing for instanced rocks (no UV seams)
function triplanar(material, scale) {
  material.onBeforeCompile = shader => {
    shader.uniforms.uTriScale = { value: scale };
    shader.uniforms.uBlind = BLIND;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTpPos;\nvarying vec3 vTpN;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 tpW = vec4(transformed, 1.0);
        vec3 tpN = objectNormal;
        #ifdef USE_INSTANCING
          tpW = instanceMatrix * tpW;
          tpN = mat3(instanceMatrix) * tpN;
        #endif
        vTpPos = (modelMatrix * tpW).xyz;
        vTpN = normalize(mat3(modelMatrix) * tpN);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vTpPos;
        varying vec3 vTpN;
        uniform float uTriScale;
        uniform float uBlind;
        vec3 tpW() { vec3 w = pow(abs(normalize(vTpN)), vec3(4.0)); return w / (w.x + w.y + w.z); }
        vec4 tpSample(sampler2D t) {
          vec3 w = tpW(); vec3 p = vTpPos * uTriScale;
          return texture2D(t, p.zy) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z;
        }`)
      .replace('#include <map_fragment>', '#ifdef USE_MAP\n diffuseColor *= tpSample(map);\n#endif')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness;\n#ifdef USE_ROUGHNESSMAP\n roughnessFactor *= tpSample(roughnessMap).g;\n#endif')
      .replace('#include <normal_fragment_maps>', `#ifdef USE_NORMALMAP
        {
          vec3 n = normalize(vTpN); vec3 w = tpW(); vec3 p = vTpPos * uTriScale;
          vec3 tx = texture2D(normalMap, p.zy).xyz * 2.0 - 1.0;
          vec3 ty = texture2D(normalMap, p.xz).xyz * 2.0 - 1.0;
          vec3 tz = texture2D(normalMap, p.xy).xyz * 2.0 - 1.0;
          vec3 nx = vec3(tx.xy + n.zy, abs(tx.z) * n.x).zyx;
          vec3 ny = vec3(ty.xy + n.xz, abs(ty.z) * n.y).xzy;
          vec3 nz = vec3(tz.xy + n.xy, abs(tz.z) * n.z);
          vec3 wn = normalize(nx * w.x + ny * w.y + nz * w.z);
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        }
        #endif`)
      .replace('#include <opaque_fragment>', `if (uBlind > 0.001) {
          // blind view: rocks are faint silhouettes, a cold rim against the dark
          vec3 Vb = normalize(cameraPosition - vTpPos);
          float rimB = pow(1.0 - abs(dot(normalize(vTpN), Vb)), 2.5);
          vec3 sil = vec3(0.006, 0.008, 0.014) + vec3(0.05, 0.12, 0.15) * rimB;
          outgoingLight = mix(outgoingLight, sil, uBlind);
        }
        #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'triplanar';
  return material;
}

function onLayer1(obj) { obj.traverse(o => { if (o.isMesh) o.layers.enable(1); }); return obj; }
// layer 3: small detail (pebbles, scrub, particles, glow pools) the mirror pass skips
const DETAIL = 3;
const MIRROR_ONLY = 4;   // coarse stand-ins only the mirror camera sees
const MAIN_ONLY = 5;     // full-detail meshes the mirror camera skips
function detail(obj) { obj.traverse(o => { if (o.isMesh) o.layers.set(DETAIL); }); return obj; }
// upload only the live part of an instanced mesh's buffers (not the whole pool every frame)
function dirty(mesh, n, color) {
  if (n <= 0) return;
  const m = mesh.instanceMatrix;
  m.clearUpdateRanges(); m.addUpdateRange(0, n * 16); m.needsUpdate = true;
  if (color && mesh.instanceColor) { const c = mesh.instanceColor; c.clearUpdateRanges(); c.addUpdateRange(0, n * 3); c.needsUpdate = true; }
}

// GPU wind: bends instanced foliage by height, phase from the instance's world position
function windy(material, timeUniform, amount) {
  material.onBeforeCompile = sh => {
    sh.uniforms.uWind = timeUniform;
    sh.vertexShader = 'uniform float uWind;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 ip = instanceMatrix[3].xyz;
        float gust = sin(uWind * 0.7 + ip.x * 0.004 - ip.z * 0.003) * 0.5 + 0.5;
        float w = sin(uWind * 2.1 + ip.x * 0.021 + ip.z * 0.017) * (0.5 + gust) + sin(uWind * 4.3 + ip.x * 0.09) * 0.25;
        float bend = position.y * position.y * ${amount.toFixed(3)};
        transformed.x += w * bend;
        transformed.z += w * bend * 0.6;
      #endif`);
  };
  material.customProgramCacheKey = () => 'windy' + amount;
  return material;
}

// Wakes on the glass: each skimmer drags a Kelvin-style V of ripples plus a bow ring.
// Returns a 2D slope used to bend the reflection; finite differences of one height field.
const WAKE_GLSL = `
  uniform vec4 uWake[8];        // x, z, heading, strength (0 = unused)
  uniform float uTime;
  float wakeH(vec2 p) {
    float h = 0.0;
    for (int i = 0; i < 8; i++) {
      vec4 w = uWake[i];
      if (w.w <= 0.0) continue;
      vec2 d = p - w.xy;
      float r = length(d);
      if (r > 420.0) continue;
      vec2 fwd = vec2(cos(w.z), sin(w.z));
      float along = -dot(d, fwd);                       // distance behind the skimmer
      float side = abs(d.x * fwd.y - d.y * fwd.x);
      float arm = abs(side - along * 0.36);             // distance from the V's arms (about 19.5 degrees)
      float vee = step(0.0, along) * exp(-along / 260.0) * exp(-arm * arm / 300.0);
      h += sin(arm * 0.32 - along * 0.18 + uTime * 6.0) * vee * w.w;
      float bow = exp(-pow((r - 26.0) / 14.0, 2.0));     // ring pushed out by the hull
      h += sin(r * 0.45 - uTime * 9.0) * bow * 0.6 * w.w;
    }
    return h;
  }
  vec2 wakeSlope(vec2 p) {
    float e = 2.0;
    float c = wakeH(p);
    return vec2(wakeH(p + vec2(e, 0.0)) - c, wakeH(p + vec2(0.0, e)) - c) / e;
  }`;

export const PRESETS = {
  low:    { pr: 0.75, shadow: 0,    mirror: 0,    vol: 0,  volScale: 0,    bloom: 3, dirt: 0, lightEvery: 0, terrainShadow: false, pebbles: 0.35, glint: 0, tex: 512 },
  medium: { pr: 1.0,  shadow: 1024, mirror: 0,    vol: 18, volScale: 0.25, bloom: 5, dirt: 0,  lightEvery: 2, terrainShadow: false, pebbles: 0.7,  glint: 1, tex: 512 },
  high:   { pr: 1.0,  shadow: 1536, mirror: 0.35, vol: 26, volScale: 0.35, bloom: 6, dirt: 2.2,  lightEvery: 2, terrainShadow: false, pebbles: 1,    glint: 1, tex: 512 },
  ultra:  { pr: 1.5,  shadow: 2048, mirror: 0.5,  vol: 40, volScale: 0.5,  bloom: 7, dirt: 2.6,  lightEvery: 1, terrainShadow: true,  pebbles: 1,    glint: 1, tex: 1024 },
};

// ================================================================ Renderer
export class Renderer {
  constructor(canvas, labelsEl) {
    this.canvas = canvas;
    this.labelsEl = labelsEl;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
    const r = this.renderer;
    r.toneMapping = THREE.NoToneMapping;           // tone mapping happens in the grading pass
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.shadowMap.autoUpdate = false;

    this.scene = new THREE.Scene();
    this.ribbons = engineRibbons();
    this.scene.add(this.ribbons.mesh);
    this.camera = new THREE.PerspectiveCamera(42, 1, 5, 12000);
    this.camera.layers.enable(DETAIL);
    this.camera.layers.enable(MAIN_ONLY);
    this.camTarget = new THREE.Vector3(1300, 0, 1300);
    this.time = 0;
    this.shakeAmt = 0;
    this.flash = 0;
    this.quality = 'high';
    this.P = PRESETS.high;
    this.resScale = 1;          // dynamic resolution multiplier (0.6 .. 1)
    this.frameNo = 0;
    this.v3 = new THREE.Vector3(); this.v3b = new THREE.Vector3();
    this.frustum = new THREE.Frustum(); this.projScreen = new THREE.Matrix4(); this.sphere = new THREE.Sphere();
    this.ray = new THREE.Raycaster(); this.ndc = new THREE.Vector2(); this.groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.labels = new Map();
    this.players = new Map();
    this.heightCache = new Map();
    this.particles = [];

    this.texSize = 512;
    this.tex = {
      sand: makeSand(512), rock: makeRock(512), hull: makeHull(256),
      glass: makeGlassNormal(256), glow: makeGlow(128),
    };
    this.makeLights();
    this.makeSky();
    this.makePipeline();
    this.makeShared();
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  // ------------------------------------------------------------ lights & sky
  makeLights() {
    const sun = new THREE.DirectionalLight(SUN_COLOR, 4.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera;
    sc.left = -1000; sc.right = 1000; sc.top = 1000; sc.bottom = -1000; sc.near = 10; sc.far = 5000;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 1.2;
    this.scene.add(sun, sun.target);
    this.sun = sun;
    this.hemi = new THREE.HemisphereLight(0x8fa6d8, 0x9a6a40, 0.55);
    this.scene.add(this.hemi);

    // depth from the sun for the volumetric pass (only layer-1 occluders)
    this.lightCam = new THREE.OrthographicCamera(-1500, 1500, 1500, -1500, 10, 7000);
    this.lightCam.layers.set(1);
    this.lightRT = new THREE.WebGLRenderTarget(1024, 1024, { depthTexture: new THREE.DepthTexture(1024, 1024) });
    this.depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });
  }

  makeSky() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { uSun: { value: SUN_DIR }, uSunCol: { value: SUN_COLOR }, uDusk: { value: 0 }, uBlind: BLIND },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position.z = gl_Position.w; }`,
      fragmentShader: `varying vec3 vDir; uniform vec3 uSun; uniform vec3 uSunCol; uniform float uDusk, uBlind;
        void main(){
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 horizon = mix(vec3(1.05, 0.52, 0.30) * 1.3, vec3(1.25, 0.34, 0.14) * 1.15, uDusk);
          vec3 zenith = mix(vec3(0.09, 0.13, 0.30), vec3(0.06, 0.05, 0.16), uDusk);
          vec3 ground = vec3(0.35, 0.20, 0.13);
          vec3 c = h > 0.0 ? mix(horizon, zenith, pow(h, 0.45)) : mix(horizon, ground, pow(-h, 0.4));
          float s = max(dot(d, uSun), 0.0);
          c += uSunCol * (pow(s, 16.0) * 0.3 + pow(s, 120.0) * 0.8);
          c += uSunCol * smoothstep(0.9993, 0.9997, s) * 40.0;     // sun disc: blooms
          c = mix(c, vec3(0.004, 0.005, 0.01) + vec3(0.04, 0.012, 0.01) * pow(1.0 - abs(h), 6.0), uBlind);
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(8000, 48, 24), mat);
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    // image-based lighting from the same sky
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), mat));
    this.scene.environment = pmrem.fromScene(envScene, 0.02).texture;
    this.scene.environmentIntensity = 0.55;
    pmrem.dispose();
  }

  // ------------------------------------------------------------ post pipeline
  makePipeline() {
    const r = this.renderer;
    this.sceneRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(1, 1) });
    this.volRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });       // this frame's raw march
    // temporal history, ping-ponged: the resolved result of frame N is the history of frame N+1
    this.volHist = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
    this.volCur = 0;
    this.prevVP = new THREE.Matrix4();
    this.volFresh = true;

    this.volMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: this.sceneRT.depthTexture }, tLight: { value: this.lightRT.depthTexture },
        uProjInv: { value: new THREE.Matrix4() }, uViewInv: { value: new THREE.Matrix4() }, uLightVP: { value: new THREE.Matrix4() },
        uCam: { value: new THREE.Vector3() }, uSun: { value: SUN_DIR }, uSunCol: { value: new THREE.Color(1.0, 0.62, 0.36).multiplyScalar(15) },
        uAmb: { value: new THREE.Color(0.07, 0.08, 0.12) }, uDensity: { value: 0.0005 }, uFall: { value: 1 / 120 },
        uTime: { value: 0 }, uMax: { value: 3200 }, uStorm: { value: 0 }, uSteps: { value: 40 },
        uFrame: { value: 0 }, uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
        uCenter: { value: new THREE.Vector2() }, uStormR: { value: 1e6 }, uStormOn: { value: 0 },
        uGlow: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
        uGlowCol: { value: Array.from({ length: 4 }, () => new THREE.Color()) },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        varying vec2 vUv;
        uniform sampler2D tDepth, tLight;
        uniform mat4 uProjInv, uViewInv, uLightVP;
        uniform vec3 uCam, uSun, uSunCol, uAmb;
        uniform float uDensity, uFall, uTime, uMax, uStorm, uSteps, uFrame, uStormR, uStormOn;
        uniform vec2 uWindDir, uCenter;
        uniform vec4 uGlow[4];
        uniform vec3 uGlowCol[4];
        float h3(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float n3(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f*f*(3.0-2.0*f);
          return mix(mix(mix(h3(i), h3(i+vec3(1,0,0)), f.x), mix(h3(i+vec3(0,1,0)), h3(i+vec3(1,1,0)), f.x), f.y),
                     mix(mix(h3(i+vec3(0,0,1)), h3(i+vec3(1,0,1)), f.x), mix(h3(i+vec3(0,1,1)), h3(i+vec3(1,1,1)), f.x), f.y), f.z); }
        float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
        void main(){
          float d = texture2D(tDepth, vUv).r;
          vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); v /= v.w;
          vec3 wp = (uViewInv * v).xyz;
          vec3 rd = wp - uCam; float L = length(rd); rd /= L; L = min(L, uMax);
          float stepL = L / uSteps;
          // a new jitter offset every frame (golden-ratio sequence); the temporal pass averages them
          float j = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803398875);
          float mu = dot(rd, uSun); const float g = 0.62;
          float phase = (1.0 - g*g) / (12.566 * pow(1.0 + g*g - 2.0*g*mu, 1.5));
          vec3 stormTint = mix(vec3(1.0), vec3(1.4, 0.75, 0.45), uStorm);
          float T = 1.0; vec3 S = vec3(0.0);
          for (int i = 0; i < 64; i++) {
            if (float(i) >= uSteps) break;
            vec3 p = uCam + rd * (float(i) + j) * stepL;
            float dens = uDensity * (1.0 + uStorm * 2.5) * exp(-max(p.y, 0.0) * uFall);
            // dust carried by the wind: two noise octaves scrolling downwind plus slow gust fronts
            vec2 wt = uWindDir * uTime;
            float nA = n3(p * vec3(0.0035, 0.008, 0.0035) - vec3(wt.x * 0.09, 0.0, wt.y * 0.09));
            float nB = n3(p * vec3(0.011, 0.02, 0.011) - vec3(wt.x * 0.35, uTime * 0.05, wt.y * 0.35));
            float front = smoothstep(0.55, 1.0, sin(dot(p.xz, uWindDir) * 0.0016 - uTime * 0.45) * 0.5 + 0.5);
            dens *= (0.35 + 1.0 * nA + 0.45 * nB) * (1.0 + front * 1.3);
            // the storm wall: a thick, reddish band of dust at the storm radius
            float wall = uStormOn * exp(-abs(length(p.xz - uCenter) - uStormR) / 220.0) * exp(-max(p.y, 0.0) / 380.0);
            dens *= 1.0 + wall * 2.0;
            vec4 lp = uLightVP * vec4(p, 1.0);
            vec3 lc = lp.xyz / lp.w * 0.5 + 0.5;
            float lit = 1.0;
            if (lc.x > 0.0 && lc.x < 1.0 && lc.y > 0.0 && lc.y < 1.0 && lc.z < 1.0) lit = step(lc.z - 0.0015, texture2D(tLight, lc.xy).r);
            float a = dens * stepL;
            vec3 glow = vec3(0.0);
            for (int k = 0; k < 4; k++) {        // flares and burrower throats light the dust around them
              vec4 gl = uGlow[k];
              if (gl.w <= 0.0) continue;
              vec3 dg = p - gl.xyz;
              glow += uGlowCol[k] * gl.w / (1.0 + dot(dg, dg) / 9000.0);
            }
            S += T * a * ((uSunCol * lit * phase + uAmb) * mix(stormTint, vec3(1.5, 0.62, 0.32), wall * 0.7) + glow);
            T *= exp(-a);
          }
          gl_FragColor = vec4(S, T);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.volQuad = new FullScreenQuad(this.volMat);
    // temporal resolve: reproject last frame's result, clamp it to this frame's neighbourhood
    // (so moving shafts don't smear), then blend 85% history
    this.volResolve = new THREE.ShaderMaterial({
      uniforms: { tCur: { value: null }, tHist: { value: null }, tDepth: { value: this.sceneRT.depthTexture },
        uProjInv: { value: new THREE.Matrix4() }, uViewInv: { value: new THREE.Matrix4() }, uPrevVP: { value: new THREE.Matrix4() },
        uTexel: { value: new THREE.Vector2() }, uFresh: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D tCur, tHist, tDepth;
        uniform mat4 uProjInv, uViewInv, uPrevVP; uniform vec2 uTexel; uniform float uFresh;
        void main(){
          vec4 c = texture2D(tCur, vUv);
          vec4 mn = c, mx = c;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec4 n = texture2D(tCur, vUv + vec2(float(x), float(y)) * uTexel);
            mn = min(mn, n); mx = max(mx, n);
          }
          float d = texture2D(tDepth, vUv).r;
          vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); v /= v.w;
          vec4 wp = uViewInv * v;
          vec4 pp = uPrevVP * vec4(wp.xyz, 1.0);
          vec2 puv = pp.xy / pp.w * 0.5 + 0.5;
          float valid = (puv.x > 0.0 && puv.x < 1.0 && puv.y > 0.0 && puv.y < 1.0 && uFresh < 0.5) ? 1.0 : 0.0;
          vec4 h = clamp(texture2D(tHist, puv), mn, mx);
          gl_FragColor = mix(c, h, 0.85 * valid);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.volResolveQuad = new FullScreenQuad(this.volResolve);

    this.composer = new EffectComposer(r);
    this.compositePass = new ShaderPass({
      uniforms: { tScene: { value: null }, tVol: { value: null }, tDepth: { value: null }, uVolOn: { value: 1 }, uFogOn: { value: 0 }, uBlind: { value: 0 },
        uVolSize: { value: new THREE.Vector2(1, 1) }, uNear: { value: 1 }, uFar: { value: 10000 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D tScene, tVol, tDepth; uniform float uVolOn, uFogOn, uNear, uFar, uBlind;
        uniform vec2 uVolSize;
        float lin(float d){ float z = d * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
        // depth-aware upsample: of the 4 low-res texels around this pixel, trust the ones whose
        // depth matches ours, so light shafts stop at silhouettes instead of haloing past them
        vec4 volUp() {
          vec2 st = vUv * uVolSize - 0.5;
          vec2 i0 = floor(st), f = st - i0;
          float dc = lin(texture2D(tDepth, vUv).r);
          vec4 acc = vec4(0.0); float wsum = 0.0;
          for (int k = 0; k < 4; k++) {
            vec2 o = vec2(float(k - (k / 2) * 2), float(k / 2));
            vec2 uv = (i0 + o + 0.5) / uVolSize;
            float bw = (o.x > 0.5 ? f.x : 1.0 - f.x) * (o.y > 0.5 ? f.y : 1.0 - f.y);
            float dz = abs(lin(texture2D(tDepth, uv).r) - dc) / max(dc, 1.0);
            float w = bw * (1.0 / (1e-3 + dz * 40.0)) + 1e-5;
            acc += texture2D(tVol, uv) * w; wsum += w;
          }
          return acc / wsum;
        }
        void main(){ vec4 s = texture2D(tScene, vUv);
          vec3 c = s.rgb;
          if (uVolOn > 0.5) { vec4 v = volUp(); c = s.rgb * v.a + v.rgb; }
          else if (uFogOn > 0.5) { float f = smoothstep(0.2, 1.0, 1.0 - vUv.y) * 0.0 + (1.0 - vUv.y) * 0.12 + 0.05;
            c = mix(c, vec3(0.9, 0.55, 0.32), f * 0.55 * (1.0 - uBlind)); }
          gl_FragColor = vec4(c, 1.0); }`,
    }, 'none');
    // ShaderPass clones its uniforms (render-target textures can't be cloned), so assign after
    this.compositePass.uniforms.tScene.value = this.sceneRT.texture;
    this.compositePass.uniforms.tVol.value = this.volHist[0].texture;
    this.compositePass.uniforms.tDepth.value = this.sceneRT.depthTexture;
    this.compositePass.uniforms.uBlind = BLIND;
    this.bloomPass = new DualBloomPass({ strength: 0.55, threshold: 1.05, knee: 0.7, levels: 6, dirt: makeLensDirt(256), dirtAmount: 0 });
    // grading: exposure, white balance and ACES tone mapping stay analytic (they need the HDR
    // range); everything after is one lookup into a 3D LUT blended from the current moods
    this.moodLUT = new MoodLUT();
    this.reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.ca = 0;
    this.moodW = { final: 0, storm: 0, victory: 0, death: 0, blind: 0 };
    this.gradePass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null }, tLUT: { value: null }, uExposure: { value: 1.0 },
        uWB: { value: new THREE.Vector3(1.03, 1.0, 0.95) }, uVignette: { value: 0.42 }, uGrain: { value: 0.035 },
        uTime: { value: 0 }, uStorm: { value: 0 }, uDeath: { value: 0 }, uFlash: { value: 0 }, uCA: { value: 0 },
        uBlind: BLIND, uWhite: { value: 0 },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `precision highp sampler3D;
        varying vec2 vUv; uniform sampler2D tDiffuse; uniform sampler3D tLUT;
        uniform float uExposure, uVignette, uGrain, uTime, uFlash, uCA, uBlind, uWhite;
        uniform vec3 uWB;
        vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
        float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
        void main(){
          vec2 q = vUv - 0.5;
          vec3 c;
          if (uCA > 0.001) {
            // chromatic aberration: red and blue split radially, strongest at the edges
            vec2 off = q * dot(q, q) * uCA * 0.06;
            c = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
          } else c = texture2D(tDiffuse, vUv).rgb;
          c = aces(c * uExposure * uWB);
          vec3 g = pow(c, vec3(1.0 / 2.2));                       // display space
          const float N = 32.0;
          g = texture(tLUT, g * ((N - 1.0) / N) + 0.5 / N).rgb;    // sample texel centres
          g *= 1.0 - (uVignette + uBlind * 0.55) * dot(q, q) * 2.0;
          g = mix(g, vec3(1.0, 0.75, 0.55), uFlash * 0.35);
          g += (hash(vUv * 1000.0 + fract(uTime) * 100.0) - 0.5) * (uGrain + uBlind * 0.03);
          g = mix(g, vec3(1.0, 0.97, 0.92), uWhite);              // flared: white-out
          gl_FragColor = vec4(clamp(g, 0.0, 1.0), 1.0);
        }`,
    });
    this.gradePass.uniforms.tLUT.value = this.moodLUT.texture;
    this.fxaaPass = new FXAAPass();
    this.composer.addPass(this.compositePass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.gradePass);
    this.composer.addPass(this.fxaaPass);
  }

  setQuality(q) {
    if (!PRESETS[q]) q = 'high';
    const prevShadow = this.P.shadow > 0;
    this.quality = q;
    const P = this.P = PRESETS[q];
    this.volMat.uniforms.uSteps.value = P.vol;
    this.volActive = P.vol > 0 && !(this.blindV >= 0.99);
    this.compositePass.uniforms.uVolOn.value = this.volActive ? 1 : 0;
    this.compositePass.uniforms.uFogOn.value = P.vol > 0 ? 0 : 1;
    this.bloomPass.enabled = P.bloom > 0;
    this.bloomPass.levels = P.bloom;
    this.bloomPass.combine.uniforms.uDirt.value = P.dirt;
    this.bloomPass.strength = P.bloom >= 6 ? 0.55 : 0.5;
    const shadowOn = P.shadow > 0;
    this.sun.castShadow = shadowOn;
    if (shadowOn) {
      if (this.sun.shadow.mapSize.x !== P.shadow) {
        this.sun.shadow.mapSize.set(P.shadow, P.shadow);
        if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
      }
    }
    if (prevShadow !== shadowOn) this.scene.traverse(o => { if (o.material && o.material.needsUpdate !== undefined) o.material.needsUpdate = true; });
    if (this.terrain) this.terrain.castShadow = P.terrainShadow;
    for (const m of this.densityMeshes || []) m.count = Math.floor(m.userData.total * P.pebbles);
    this.glintUniform.value = P.glint;
    const upgrade = P.tex > this.texSize;
    if (upgrade) this.upgradeTextures(P.tex);
    this.resize();
    // materials were flagged for a rebuild: compile them now rather than mid-game
    if ((prevShadow !== shadowOn || upgrade) && this.map && !this.building) this.warmUp();
  }

  // Ultra: regenerate sand and rock at 1024² the first time it's chosen, and swap them in place
  upgradeTextures(size) {
    this.texSize = size;
    const swap = (oldSet, newSet) => {
      for (const k of Object.keys(newSet)) { newSet[k].repeat.copy(oldSet[k].repeat); }
      this.scene.traverse(o => {
        const m = o.material; if (!m) return;
        for (const k of ['map', 'normalMap', 'roughnessMap']) if (m[k] && Object.values(oldSet).includes(m[k])) {
          const key = Object.keys(oldSet).find(n => oldSet[n] === m[k]);
          m[k] = newSet[key]; m.needsUpdate = true;
        }
      });
      for (const k of Object.keys(oldSet)) oldSet[k].dispose();
    };
    for (const m of Object.values(this.mat)) for (const k of ['map', 'normalMap', 'roughnessMap']) if (m[k]) m.userData[k] = m[k];
    const sand = makeSand(size), rock = makeRock(size);
    swap(this.tex.sand, sand); swap(this.tex.rock, rock);
    // shared materials that aren't in the scene right now
    for (const m of Object.values(this.mat)) for (const k of ['map', 'normalMap', 'roughnessMap']) {
      const old = m.userData[k];
      if (!old) continue;
      for (const [oldSet, newSet] of [[this.tex.sand, sand], [this.tex.rock, rock]]) {
        const key = Object.keys(oldSet).find(n => oldSet[n] === old);
        if (key) { m[k] = newSet[key]; m.needsUpdate = true; }
      }
    }
    this.tex.sand = sand; this.tex.rock = rock;
  }

  // called by the game loop with the smoothed frame time; trades resolution for frame rate
  adaptResolution(avgMs) {
    const target = 1000 / 58;
    let s = this.resScale;
    if (avgMs > target * 1.15) s = Math.max(0.6, s * Math.sqrt(target / avgMs));
    else if (avgMs < target * 0.8) s = Math.min(1, s + 0.025);
    if (Math.abs(s - this.resScale) > 0.001) { this.resScale = s; this.resize(); }
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    const pr = Math.max(0.4, Math.min(devicePixelRatio || 1, this.P.pr) * this.resScale);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const W = Math.floor(w * pr), H = Math.floor(h * pr);
    this.sceneRT.setSize(W, H);
    const vs = this.P.volScale || 0.25;
    const vw = Math.max(1, Math.floor(W * vs)), vh = Math.max(1, Math.floor(H * vs));
    this.volRT.setSize(vw, vh);
    for (const t of this.volHist) t.setSize(vw, vh);
    this.compositePass.uniforms.uVolSize.value.set(vw, vh);
    this.volResolve.uniforms.uTexel.value.set(1 / vw, 1 / vh);
    this.volFresh = true;
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(Math.floor(W), Math.floor(H));
    if (this.reflector && this.P.mirror) this.reflector.getRenderTarget().setSize(Math.max(64, Math.floor(W * this.P.mirror)), Math.max(64, Math.floor(H * this.P.mirror)));
  }

  // ------------------------------------------------------------ shared assets
  makeShared() {
    const t = this.tex;
    this.wind = { value: 0 };
    this.flareCol = new THREE.Color(2.2, 5, 6);
    this.flareBig = new THREE.Color(6, 2.6, 5);
    this.glassTime = { value: 0 };
    this.wakeData = Array.from({ length: 8 }, () => new THREE.Vector4());
    this.glintUniform = { value: 1 };
    for (const k of ['map', 'normalMap', 'roughnessMap']) t.sand[k].repeat.set(1, 1);
    this.mat = {
      rock: triplanar(new THREE.MeshStandardMaterial({ map: t.rock.map, normalMap: t.rock.normalMap, roughnessMap: t.rock.roughnessMap, roughness: 1, vertexColors: true }), 1 / 230),
      bone: triplanar(new THREE.MeshStandardMaterial({ color: 0xf0e2c8, map: t.rock.map, normalMap: t.rock.normalMap, roughnessMap: t.rock.roughnessMap, roughness: 0.9 }), 1 / 60),
      pebble: triplanar(new THREE.MeshStandardMaterial({ map: t.rock.map, normalMap: t.rock.normalMap, roughness: 0.95, color: 0xb09080 }), 1 / 30),
      scrub: windy(new THREE.MeshStandardMaterial({ color: 0x5a5a2c, roughness: 0.9, flatShading: true }), this.wind, 0.16),
      grass: windy(new THREE.MeshStandardMaterial({ color: 0x8a7a3c, roughness: 0.95, side: THREE.DoubleSide }), this.wind, 0.22),
      crystal: new THREE.MeshStandardMaterial({ color: 0x9fe6ee,
        normalMap: t.rock.normalMap, normalScale: new THREE.Vector2(0.12, 0.12),
        roughnessMap: t.rock.roughnessMap, roughness: 0.24, metalness: 0.1, emissive: 0x2aa8c0, emissiveIntensity: 0.6, envMapIntensity: 2.2 }),
      flesh: new THREE.MeshStandardMaterial({ color: 0x4a2a1e, roughness: 0.45, normalMap: t.rock.normalMap, normalScale: new THREE.Vector2(1.5, 1.5) }),
      fleshInner: new THREE.MeshStandardMaterial({ color: 0x4a2a1e, roughness: 0.45, normalMap: t.rock.normalMap, normalScale: new THREE.Vector2(1.5, 1.5), side: THREE.DoubleSide }),
      mound: new THREE.MeshStandardMaterial({ roughness: 1, color: 0xc0884f,
        normalMap: t.sand.normalMap, normalScale: new THREE.Vector2(0.65, 0.65),
        roughnessMap: t.sand.roughnessMap }),
      maw: new THREE.MeshBasicMaterial({ vertexColors: true }),
      exhaust: new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.4, 0.9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      // dashing plumes run white-hot so the bloom flares around them
      exhaustDash: new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 3.8, 1.2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      canopy: new THREE.MeshStandardMaterial({ color: 0x0a1a22, roughness: 0.04, metalness: 0.2, envMapIntensity: 2.5, emissive: 0x0a3040, emissiveIntensity: 0.6 }),
    };
    t.rock.normalMap.repeat.set(3, 3);

    // skimmer parts (unit size, nose along +x)
    const shape = new THREE.Shape();
    shape.moveTo(1.25, 0);
    shape.quadraticCurveTo(0.35, -0.95, -0.85, -0.72);
    shape.lineTo(-0.6, 0);
    shape.lineTo(-0.85, 0.72);
    shape.quadraticCurveTo(0.35, 0.95, 1.25, 0);
    const hull = new THREE.ExtrudeGeometry(shape, { depth: 0.22, bevelEnabled: true, bevelThickness: 0.1, bevelSize: 0.08, bevelSegments: 3, curveSegments: 18 });
    hull.rotateX(Math.PI / 2);
    hull.translate(0, 0.3, 0);
    const fin = new THREE.BoxGeometry(0.38, 0.28, 0.05).toNonIndexed(); fin.translate(-0.48, 0.48, 0);
    const manta = new THREE.Shape();
    manta.moveTo(1.1, 0);
    manta.quadraticCurveTo(0.6, -0.5, -0.2, -1.05);
    manta.lineTo(-0.8, -0.55); manta.lineTo(-0.55, 0); manta.lineTo(-0.8, 0.55); manta.lineTo(-0.2, 1.05);
    manta.quadraticCurveTo(0.6, 0.5, 1.1, 0);
    const mantaG = new THREE.ExtrudeGeometry(manta, { depth: 0.18, bevelEnabled: true, bevelThickness: 0.08, bevelSize: 0.07, bevelSegments: 3, curveSegments: 14 });
    mantaG.rotateX(Math.PI / 2); mantaG.translate(0, 0.3, 0);
    const finL = new THREE.BoxGeometry(0.3, 0.32, 0.04).toNonIndexed(); finL.translate(-0.55, 0.5, -0.45);
    const finR = finL.clone(); finR.translate(0, 0, 0.9);
    const needle = new THREE.Shape();
    needle.moveTo(1.55, 0);
    needle.quadraticCurveTo(0.3, -0.55, -0.9, -0.5); needle.lineTo(-0.7, 0); needle.lineTo(-0.9, 0.5);
    needle.quadraticCurveTo(0.3, 0.55, 1.55, 0);
    const needleG = new THREE.ExtrudeGeometry(needle, { depth: 0.26, bevelEnabled: true, bevelThickness: 0.1, bevelSize: 0.06, bevelSegments: 3, curveSegments: 14 });
    needleG.rotateX(Math.PI / 2); needleG.translate(0, 0.3, 0);
    const spine = new THREE.BoxGeometry(1.1, 0.12, 0.06).toNonIndexed(); spine.translate(0.1, 0.52, 0);
    const strip = g => { g.deleteAttribute('uv'); return g; };
    this.geo = {
      hull: mergeGeometries([hull, fin].map(strip)),
      hull1: mergeGeometries([mantaG, finL, finR].map(strip)),
      hull2: mergeGeometries([needleG, spine, fin.clone()].map(strip)),
      canopy: new THREE.SphereGeometry(1, 24, 14).scale(0.42, 0.2, 0.26).translate(0.28, 0.36, 0),
      engine: new THREE.CylinderGeometry(0.15, 0.19, 0.62, 16).rotateZ(Math.PI / 2),
      nozzle: new THREE.CircleGeometry(0.14, 16).rotateY(-Math.PI / 2),
      plume: new THREE.ConeGeometry(0.15, 1, 14, 1, true).rotateZ(Math.PI / 2).translate(-0.5, 0, 0),
      glowPlane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      grassTuft: (() => {
        // 6 tapered blades leaning outwards; tips higher than 1 sway the most
        const blades = [];
        for (let k = 0; k < 6; k++) {
          const b = new THREE.PlaneGeometry(0.22, 1, 1, 3).translate(0, 0.5, 0);
          const p = b.attributes.position;
          for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setX(i, p.getX(i) * (1 - y * 0.85)); p.setZ(i, y * y * 0.25); }
          b.rotateY(k * 1.05 + (k % 2) * 0.4);
          b.scale(1, 0.7 + (k % 3) * 0.2, 1);
          blades.push(b);
        }
        const m = mergeGeometries(blades); m.computeVertexNormals(); return m;
      })(),
    };
    // box-projected uvs for the hulls so the plating texture lands nicely
    for (const key of ['hull', 'hull1', 'hull2']) {
      const g = this.geo[key], pos = g.attributes.position, uv = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) { uv[i * 2] = pos.getX(i) * 0.45; uv[i * 2 + 1] = pos.getZ(i) * 0.45 + pos.getY(i) * 0.3; }
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.computeVertexNormals();
    }
    // small parts are merged per type so a skimmer costs a handful of draw calls
    const stripG = (z, ry) => new THREE.BoxGeometry(0.9, 0.03, 0.03).rotateY(ry).translate(0.05, 0.47, z);
    this.geo.strips = [0.32, 0.55, 0.32].map((z, t) => mergeGeometries([stripG(-z, -(t === 1 ? 0.5 : 0.25)), stripG(z, t === 1 ? 0.5 : 0.25)]));
    const pair = (g, x) => mergeGeometries([g.clone().translate(x, 0.24, -0.5), g.clone().translate(x, 0.24, 0.5)]);
    this.geo.engines = pair(this.geo.engine, -0.45);
    this.geo.nozzles = pair(this.geo.nozzle, -0.77);
    this.geo.plumes = pair(this.geo.plume, -0.76);

    // shards: instanced emissive crystals plus ground light pools
    const shardMat = new THREE.MeshStandardMaterial({ color: 0x303030, roughness: 0.12, metalness: 0.2 });
    shardMat.onBeforeCompile = s => {
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n#if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )\n totalEmissiveRadiance = vColor.rgb * 1.0;\n#endif');
    };
    this.shards = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0).scale(0.6, 1.5, 0.6), shardMat, 2000);
    this.shards.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.shards.setColorAt(0, new THREE.Color());
    this.shards.frustumCulled = false;
    this.scene.add(this.shards);
    this.shardPools = new THREE.InstancedMesh(this.geo.glowPlane,
      new THREE.MeshBasicMaterial({ map: this.tex.glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), 2000);
    this.shardPools.setColorAt(0, new THREE.Color());
    this.shardPools.frustumCulled = false;
    this.shardPools.layers.set(DETAIL);
    this.scene.add(this.shardPools);

    this.shardCols = [new THREE.Color(0.3, 1.7, 2.4), new THREE.Color(2.6, 1.6, 0.4), new THREE.Color(2.6, 0.5, 1.9)];
    this.shardCols.push(...this.shardCols.map(c => c.clone().multiplyScalar(0.22)));
    this.sandCol = new THREE.Color(0.85, 0.62, 0.4);
    this.burstCol = new THREE.Color(); this.tmpCol = new THREE.Color();
    this.particlePool = [];
    this.ringPool = [];
    this.geo.ring = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

    // sand burst particles
    this.particleMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0),
      new THREE.MeshStandardMaterial({ roughness: 0.9 }), 800);
    this.particleMesh.setColorAt(0, new THREE.Color());
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = 0;
    this.particleMesh.layers.set(DETAIL);
    this.scene.add(this.particleMesh);

    // Dedicated shadow-depth materials for the dynamic casters. three.js shares one depth
    // material between all casters and only re-picks its program when e.g. the instancing flag
    // changes, so which variants exist depended on draw order: new ones compiled mid-game.
    // With these, every shared-depth user is instanced and textured, and the variants are fixed.
    this.depthMat = { hull: new THREE.MeshDepthMaterial(), front: new THREE.MeshDepthMaterial(), dbl: new THREE.MeshDepthMaterial(), inst: new THREE.MeshDepthMaterial(), teeth: new THREE.MeshDepthMaterial() };
    // burrower trail mounds
    this.mounds = onLayer1(new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 10), this.mat.mound, 300));
    this.mounds.castShadow = this.mounds.receiveShadow = true;
    this.mounds.customDepthMaterial = this.depthMat.inst;
    this.mounds.frustumCulled = false;
    this.mounds.count = 0;
    this.scene.add(this.mounds);

    // The ribbed neck follows the jumping head. All visible segments share
    // one instanced draw, including when several hunters attack together.
    this.jaws = [];
    this.necks = onLayer1(new THREE.InstancedMesh(this.mounds.geometry, this.mat.flesh, 8 * 10));
    this.necks.castShadow = this.necks.receiveShadow = true;
    this.necks.customDepthMaterial = this.depthMat.inst;
    this.necks.frustumCulled = false;
    this.necks.count = 0;
    this.scene.add(this.necks);

    // under-sand glow for burrowers in the blind view: heads and their fading trails
    this.burrowGlow = new THREE.InstancedMesh(this.geo.glowPlane,
      new THREE.MeshBasicMaterial({ map: this.tex.glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), 600);
    this.burrowGlow.setColorAt(0, new THREE.Color());
    this.burrowGlow.frustumCulled = false;
    this.burrowGlow.count = 0;
    this.scene.add(this.burrowGlow);
    // light pillars for loud ripples (blind view), one instanced draw
    this.pillarList = [];
    this.pillars = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 10, 1, true).translate(0, 0.5, 0), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: `varying float vY; varying vec3 vC; varying vec3 vN; varying vec3 vV;
        void main(){ vY = uv.y; vC = vec3(1.0);
          #ifdef USE_INSTANCING_COLOR
            vC = instanceColor;
          #endif
          vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vN = normalize(mat3(modelMatrix * instanceMatrix) * normal); vV = cameraPosition - w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `varying float vY; varying vec3 vC; varying vec3 vN; varying vec3 vV;
        void main(){ float core = pow(abs(dot(normalize(vN.xz), normalize(vV.xz))), 3.0);
          float a = pow(1.0 - vY, 1.7) * (0.25 + 0.75 * core);
          gl_FragColor = vec4(vC * a, a); }`,
    }), 12);
    this.pillars.setColorAt(0, new THREE.Color());
    this.pillars.frustumCulled = false;
    this.pillars.count = 0;
    this.scene.add(this.pillars);
    this.burrowers = new Map();   // id -> { disc, trail, ... } per burrower player
    this.rips = [];               // live sonar ripples
    this.emberCol = new THREE.Color(9, 4.2, 1.6);
    this.discPool = []; this.wormPool = [];
    this.cracks = [];             // transient warn cracks from warn(x, y)

    // thumpers: a post with a pounding head (pooled)
    this.thumpers = [];
    this.geo.thPost = new THREE.CylinderGeometry(2.2, 3.2, 34, 10).translate(0, 17, 0);
    this.geo.thHead = mergeGeometries([new THREE.CylinderGeometry(8, 8, 7, 14).translate(0, 3.5, 0), new THREE.CylinderGeometry(4, 6, 4, 10).translate(0, -2, 0)]);
    this.geo.thFeet = mergeGeometries([0, 1, 2].map(k => new THREE.BoxGeometry(22, 1.6, 2.4).translate(9, 0.8, 0).rotateY(k * 2.094)));
    this.mat.thMetal = new THREE.MeshStandardMaterial({ color: 0x3a342e, metalness: 0.85, roughness: 0.45 });
    this.mat.thLamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 1.6, 0.4) });

    // flares: a white-hot ember with a halo that rises, hangs and lights the area
    this.flares = [];
    this.flareLight = new THREE.PointLight(new THREE.Color(1, 0.62, 0.38), 0, 1400, 1);
    this.scene.add(this.flareLight);
    this.glows = [];              // transient dust glows (eruptions, flares) for the volumetrics
    this.recentPicks = [];
  }

  // Sparkling grains: a sparse grid of tiny facets, each with its own random normal. A facet
  // flashes when it mirrors the sun into the camera, so glints twinkle as the view moves.
  sandGlints(material) {
    material.onBeforeCompile = sh => {
      sh.uniforms.uArenaSize = { value: this.W };
      sh.uniforms.uGlint = this.glintUniform;
      sh.uniforms.uSunDir = { value: SUN_DIR };
      sh.uniforms.uBlind = BLIND;
      sh.uniforms.uRip = RIPPLES;
      sh.uniforms.uMe = ME; sh.uniforms.uMeFx = MEFX; sh.uniforms.uTrem = TREM; sh.uniforms.uBody = BODY;
      sh.vertexShader = 'varying vec3 vGW;\n' + sh.vertexShader.replace('#include <worldpos_vertex>',
        '#include <worldpos_vertex>\n vGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = 'varying vec3 vGW;\nuniform float uArenaSize;\nuniform float uGlint;\nuniform vec3 uSunDir;\n' + RIPPLE_GLSL + BLIND_TERRAIN_GLSL + '\n' + sh.fragmentShader
        .replace('#include <opaque_fragment>', `
          if (uBlind > 0.001) outgoingLight = mix(outgoingLight, blindTerrain(outgoingLight, vGW, smoothstep(0.42, 0.7, vColor.r), normalize((vec4(normal, 0.0) * viewMatrix).xyz)), uBlind);
          // Mark the exact collision boundary on the sand, including on slopes.
          vec2 margin = min(vGW.xz, vec2(uArenaSize) - vGW.xz);
          float edgeDist = min(margin.x, margin.y);
          float stripe = step(0.5, fract((vGW.x + vGW.z) / 32.0));
          outgoingLight *= mix(0.38, 1.0, smoothstep(-14.0, 0.0, edgeDist));
          outgoingLight = mix(outgoingLight, vec3(2.0, 0.48, 0.12),
            (1.0 - smoothstep(1.3, 3.0, abs(edgeDist))) * (0.45 + stripe * 0.55));
          #include <opaque_fragment>`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        if (uGlint > 0.0) {
          vec3 cell = floor(vGW * 0.3);
          // sin-free hash (stable at large world coordinates)
          vec3 h = fract(cell * vec3(0.1031, 0.1030, 0.0973));
          h += dot(h, h.yxz + 33.33);
          h = fract((h.xxy + h.yxx) * h.zyx);
          if (h.x > 0.88) {                                   // ~12% of cells hold a facet
            // each facet is tilted randomly around the sun/view half vector: some line up
            // perfectly and flash, and which ones do changes as the camera moves
            vec3 V = normalize(cameraPosition - vGW);
            vec3 Hv = normalize(uSunDir + V);
            vec3 fn = normalize(Hv + (vec3(h.y, fract(h.y * 7.31 + h.z), h.z) - 0.5) * 0.5);
            float spec = pow(max(dot(fn, Hv), 0.0), 220.0);
            vec2 f = fract(vGW.xz * 0.3) - 0.5;              // keep the facet a small dot inside its cell
            float dotMask = smoothstep(0.28, 0.0, length(f - (h.yz - 0.5) * 0.4));
            float lit = clamp(dot(reflectedLight.directDiffuse, vec3(0.333)) * 3.0, 0.0, 1.0);   // no glints in shadow
            reflectedLight.directSpecular += vec3(1.0, 0.82, 0.6) * spec * dotMask * lit * uGlint * 9.0;
          }
        }`);
    };
    material.customProgramCacheKey = () => 'sandGlints';
    return material;
  }

  // ------------------------------------------------------------ terrain height
  heightAt(x, z) {
    const W = this.W;
    let h = Math.pow(Math.sin(x * 0.0042 + Math.sin(z * 0.0021) * 1.8) * 0.5 + 0.5, 2.2) * 24
      + Math.pow(Math.sin((x * 0.6 + z) * 0.0063 + vnoise(x * 0.002, z * 0.002) * 3) * 0.5 + 0.5, 2) * 13
      + vnoise(x * 0.011, z * 0.011) * 5;
    const out = Math.max(0, -x, x - W, -z, z - W);
    if (out > 0) h += out * 0.28 + Math.pow(Math.sin(x * 0.003) * Math.sin(z * 0.0027) * 0.5 + 0.5, 2) * out * 0.25;
    for (const p of this.map.pans) {
      const d = Math.hypot(x - p.x, z - p.y);
      if (d < p.r + 170) {
        const f = sm(Math.min(1, Math.max(0, (d - p.r - 10) / 160)));
        h = h * f - 3 * (1 - f);
        h += Math.exp(-(((d - p.r - 6) / 9) ** 2)) * 5;   // fused lip around the glass
      }
    }
    return h;
  }

  cachedHeight(x, y) {
    const k = x * 8192 + y;
    let h = this.heightCache.get(k);
    if (h === undefined) {
      if (this.heightCache.size > 30000) this.heightCache.clear();
      h = this.heightAt(x, y);
      this.heightCache.set(k, h);
    }
    return h;
  }

  // ------------------------------------------------------------ world build
  buildWorld(world, map) {
    this.ribbons.update(null);
    if (this.worldGroup) { this.scene.remove(this.worldGroup); this.worldGroup.traverse(o => o.geometry && o.geometry.dispose()); }
    if (this.reflector) { this.scene.remove(this.reflector); this.reflector.dispose(); this.reflector = null; }
    this.W = world; this.map = map; this.heightCache.clear();
    PAN_S.value.fill(1); CRACK.value = 0;
    const g = this.worldGroup = new THREE.Group();
    this.scene.add(g);
    const R = rng(map.seed || 1);

    // terrain heightfield with PBR sand
    // On Low, spend fewer vertices on distant dunes and decorative meshes.
    // The collision map, glass radii and height sampler stay identical.
    const low = this.quality === 'low';
    const size = world + MARGIN * 2, seg = low ? 160 : 256;
    const terrainGeo = seg => {
      const geo = new THREE.PlaneGeometry(size, size, seg, seg).rotateX(-Math.PI / 2);
      const pos = geo.attributes.position, col = new Float32Array(pos.count * 3), uv = geo.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i) + world / 2, z = pos.getZ(i) + world / 2;
        const h = this.heightAt(x, z);
        pos.setXYZ(i, x, h, z);
        // ripples run across the wind and bend along each dune's contour lines: shifting the
        // ripple coordinate by height makes the crests follow the slope smoothly
        const ca = Math.cos(0.35), sa = Math.sin(0.35);
        uv.setXY(i, (x * ca - z * sa) / 90, (x * sa + z * ca + h * 0.7) / 90);
        let fused = 0;
        for (const p of map.pans) fused = Math.max(fused, 1 - sm(Math.min(1, Math.max(0, (Math.hypot(x - p.x, z - p.y) - p.r) / 90))));
        const out = Math.min(1, Math.max(0, -x, x - world, -z, z - world) / 600);
        const crest = Math.min(1, Math.max(0, h / 30));
        const c = new THREE.Color(0.82 + crest * 0.18, 0.80 + crest * 0.16, 0.78 + crest * 0.14);
        c.lerp(new THREE.Color(0.25, 0.2, 0.2), fused * 0.85).lerp(new THREE.Color(0.95, 0.7, 0.6), out * 0.4);
        col.set([c.r, c.g, c.b], i * 3);
      }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.computeVertexNormals();
      return geo;
    };
    const geo = terrainGeo(seg);
    const t = this.tex.sand;
    const terrain = new THREE.Mesh(geo, this.sandGlints(new THREE.MeshStandardMaterial({
      map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, vertexColors: true,
      normalScale: new THREE.Vector2(0.9, 0.9), roughness: 1, envMapIntensity: 0.4,
    })));
    terrain.receiveShadow = true; terrain.castShadow = this.P.terrainShadow;
    terrain.layers.set(MAIN_ONLY);
    this.terrain = terrain;
    g.add(terrain);
    // the glass only ever reflects the dunes near its rim, at a fraction of the resolution:
    // give the mirror camera its own coarse terrain (1/16 of the triangles)
    const mirrorTerrain = new THREE.Mesh(terrainGeo(64), terrain.material);
    mirrorTerrain.layers.set(MIRROR_ONLY);
    g.add(mirrorTerrain);

    // glass pans: ONE planar reflector made of every pan's disc (they share a plane)
    const discs = map.pans.map((p, pi) => {
      // concentric rings so the cracked band and the shrinking edge interpolate smoothly
      const c = new THREE.RingGeometry(0.001, p.r, 96, 6);
      const edge = new Float32Array(c.attributes.position.count);
      for (let i = 0; i < edge.length; i++) edge[i] = Math.hypot(c.attributes.position.getX(i), c.attributes.position.getY(i)) / p.r;
      c.setAttribute('aEdge', new THREE.BufferAttribute(edge, 1));
      c.setAttribute('aPan', new THREE.BufferAttribute(new Float32Array(edge.length).fill(Math.min(pi, MAX_PANS - 1)), 1));
      c.deleteAttribute('normal');
      c.translate(p.x, -p.y, 0);
      return c;
    });
    if (this.glassCheap) { this.scene.remove(this.glassCheap); this.glassCheap.geometry.dispose(); this.glassCheap = null; }
    this.panSpheres = map.pans.map(p => new THREE.Sphere(new THREE.Vector3(p.x, 0, p.y), p.r));
    if (discs.length) {
      const panGeo = mergeGeometries(discs);
      // cheap glass for Low/Medium: sky-tinted fresnel, no mirror pass
      this.glassCheap = new THREE.Mesh(panGeo.clone(), new THREE.ShaderMaterial({
        uniforms: { tNormal: { value: this.tex.glass }, uTime: this.glassTime, uWake: { value: this.wakeData },
          uBlind: BLIND, uRip: RIPPLES, uPanS: PAN_S, uCrack: CRACK, uMe: ME, uMeFx: MEFX, uTrem: TREM, uBody: BODY },
        vertexShader: `attribute float aEdge; attribute float aPan; uniform float uPanS[${MAX_PANS}]; varying vec3 vWorld; varying float vEdge; varying float vS; varying vec2 vPan;
          void main(){ vPan = uv * 2.0 - 1.0; vEdge = aEdge; vS = uPanS[int(aPan + 0.5)]; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: `uniform sampler2D tNormal; varying vec3 vWorld; varying float vEdge;
          ${WAKE_GLSL}
          ${RIPPLE_GLSL}
          ${PAN_GLSL}
          void main(){
            float e = panEdge(vEdge, vWorld);
            vec3 n = texture2D(tNormal, vWorld.xz / 260.0 + vec2(uTime * 0.004, 0.0)).xyz * 2.0 - 1.0;
            vec2 wk = wakeSlope(vWorld.xz);
            vec3 V = normalize(cameraPosition - vWorld);
            float fres = 0.32 + 0.68 * pow(1.0 - max(V.y, 0.0), 4.0);
            vec3 sky = mix(vec3(1.05, 0.52, 0.30) * 1.1, vec3(0.09, 0.13, 0.30), 0.55 + n.x * 0.25 + (wk.x + wk.y) * 1.2);
            vec3 c = vec3(0.006, 0.016, 0.022) + sky * fres * vec3(0.42, 0.6, 0.68) * 0.6;
            // wake crests catch the low sun as thin ember lines
            vec3 Hn = normalize(vec3(-wk.x * 3.0, 1.0, -wk.y * 3.0));
            c += vec3(1.2, 0.62, 0.32) * pow(max(dot(reflect(-V, Hn), normalize(vec3(-0.5, 0.42, -0.76))), 0.0), 40.0) * length(wk) * 6.0;
            c = panSunset(c, e, n.xy + wk * 2.0);
            float rim = smoothstep(0.93, 1.0, e);
            c = mix(c, vec3(1.4, 0.7, 0.35), rim * 0.65);
            c += vec3(0.25, 0.9, 1.1) * smoothstep(0.86, 0.95, e) * (1.0 - rim) * 0.25;
            c = panBlind(panCrack(c, e, vWorld), e, vWorld);
            gl_FragColor = vec4(c, 1.0);
          }`,
      }));
      this.glassCheap.rotation.x = -Math.PI / 2;
      this.glassCheap.position.y = 0.6;
      this.scene.add(this.glassCheap);
      const s = this.P.mirror || 0.35;
      this.reflector = new Reflector(panGeo, {
        textureWidth: innerWidth * s, textureHeight: innerHeight * s, clipBias: 0.003, multisample: 0,
        shader: {
          name: 'GlassPan',
          uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
            tNormal: { value: this.tex.glass }, uTime: { value: 0 }, uWake: { value: null },
            tMirrorDepth: { value: null }, uNear: { value: 1 }, uFar: { value: 10000 }, uTexel: { value: new THREE.Vector2() },
            uShimmer: { value: 0 }, uBlind: { value: 0 }, uRip: { value: null }, uPanS: { value: null }, uCrack: { value: 0 },
            uMe: { value: null }, uMeFx: { value: null }, uTrem: { value: null }, uBody: { value: null } },
          vertexShader: `uniform mat4 textureMatrix; attribute float aEdge; attribute float aPan; uniform float uPanS[${MAX_PANS}];
            varying vec4 vUv; varying vec3 vWorld; varying float vEdge; varying float vS; varying vec2 vPan;
            void main(){ vUv = textureMatrix * vec4(position, 1.0); vPan = uv * 2.0 - 1.0; vEdge = aEdge; vS = uPanS[int(aPan + 0.5)];
              vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
              gl_Position = projectionMatrix * viewMatrix * w; }`,
          fragmentShader: `uniform vec3 color; uniform sampler2D tDiffuse, tNormal, tMirrorDepth;
            uniform float uNear, uFar, uShimmer; uniform vec2 uTexel;
            varying vec4 vUv; varying vec3 vWorld; varying float vEdge;
            ${WAKE_GLSL}
            ${RIPPLE_GLSL}
            ${PAN_GLSL}
            float viewDist(vec2 uv) {
              float z = texture2D(tMirrorDepth, uv).x * 2.0 - 1.0;
              return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
            }
            void main(){
              float e = panEdge(vEdge, vWorld);
              vec2 nuv = vWorld.xz / 260.0;
              vec3 n = texture2D(tNormal, nuv + vec2(uTime * 0.004, 0.0)).xyz * 2.0 - 1.0;
              vec3 n2 = texture2D(tNormal, nuv * 2.7 - vec2(0.0, uTime * 0.006)).xyz * 2.0 - 1.0;
              vec2 wk = wakeSlope(vWorld.xz);
              vec2 dist = (n.xy + n2.xy * 0.5) * 0.018 + wk * 0.03;
              // heat shimmer just inside the fused rim
              dist += uShimmer * smoothstep(0.78, 0.97, e) * vec2(sin(vWorld.x * 0.08 + uTime * 5.0), cos(vWorld.z * 0.09 + uTime * 4.3)) * 0.006;
              vec2 uv = vUv.xy / vUv.w;
              // Taper distortion before it stretches the last row of mirror texels.
              vec2 edge = min(uv, 1.0 - uv);
              vec2 ruv = uv + dist * smoothstep(0.0, 0.045, min(edge.x, edge.y));
              // glossy reflection: the further the reflected surface is from the glass, the
              // wider the blur (crisp where a hull touches its reflection, soft for tall spires)
              // Depth reconstruction gives axial distance, as does perspective clip W.
              float surf = vUv.w;
              float gap = max(viewDist(ruv) - surf, 0.0);
              float radius = clamp(gap * 0.035, 0.0, 14.0);
              vec3 refl = texture2D(tDiffuse, ruv).rgb;
              if (radius > 0.5) {
                vec3 acc = refl; float wsum = 1.0;
                for (int k = 0; k < 10; k++) {
                  float a = float(k) * 2.39996 + uTime * 0.0;
                  float rr = sqrt((float(k) + 0.5) / 10.0) * radius;
                  acc += texture2D(tDiffuse, ruv + vec2(cos(a), sin(a)) * rr * uTexel).rgb;
                  wsum += 1.0;
                }
                refl = acc / wsum;
              }
              vec3 V = normalize(cameraPosition - vWorld);
              vec3 Hn = normalize(vec3(-wk.x * 3.0, 1.0, -wk.y * 3.0));
              float fres = 0.32 + 0.68 * pow(1.0 - clamp(dot(V, Hn), 0.0, 1.0), 4.0);
              vec3 base = vec3(0.006, 0.016, 0.022);
              vec3 c = (base + refl * fres * vec3(0.42, 0.6, 0.68)) * color;
              // wake crests catch the low sun as thin ember lines
              c += vec3(1.2, 0.62, 0.32) * pow(max(dot(reflect(-V, Hn), normalize(vec3(-0.5, 0.42, -0.76))), 0.0), 40.0) * length(wk) * 6.0;
              c = panSunset(c, e, n.xy + wk * 2.0);
              float rim = smoothstep(0.93, 1.0, e);
              c = mix(c, vec3(1.4, 0.7, 0.35), rim * 0.65);               // hot fused rim (blooms a little)
              c += vec3(0.25, 0.9, 1.1) * smoothstep(0.86, 0.95, e) * (1.0 - rim) * 0.25;
              c = panBlind(panCrack(c, e, vWorld), e, vWorld);
              gl_FragColor = vec4(c, 1.0);
            }`,
        },
      });
      this.reflector.material.uniforms.color.value = new THREE.Color(1, 1, 1);
      const gu = this.reflector.material.uniforms;
      gu.tNormal.value = this.tex.glass;
      gu.uWake.value = this.wakeData;
      gu.uTime = this.glassTime;
      gu.uBlind = BLIND; gu.uRip = RIPPLES; gu.uPanS = PAN_S; gu.uCrack = CRACK;
      gu.uMe = ME; gu.uMeFx = MEFX; gu.uTrem = TREM; gu.uBody = BODY;
      const mrt = this.reflector.getRenderTarget();
      mrt.depthTexture = new THREE.DepthTexture(mrt.width, mrt.height);
      gu.tMirrorDepth.value = mrt.depthTexture;
      gu.uTexel.value.set(1 / mrt.width, 1 / mrt.height);
      this.reflector.rotation.x = -Math.PI / 2;
      this.reflector.position.y = 0.6;
      this.scene.add(this.reflector);
      // the mirror camera skips small detail
      const rc = this.reflector.getReflectionCamera(this.camera);
      rc.layers.disable(DETAIL); rc.layers.disable(MAIN_ONLY); rc.layers.enable(MIRROR_ONLY);
    }

    // ---- procedural instancing --------------------------------------------
    // Every scattered type is split into a 4x4 grid of chunks. Each chunk is its own
    // InstancedMesh with a tight bounding sphere, so off-screen chunks are culled in the
    // main, shadow, mirror and sun-depth passes alike.
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    const setM = (mesh, i, x, y, z, sx, sy, sz, ry, rx = 0, rz = 0) => {
      dummy.position.set(x, y, z); dummy.rotation.set(rx, ry, rz); dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
    };
    // per-instance tint: small hue/brightness jitter so no two rocks look stamped
    const jitter = (mesh, i, base, amt = 0.12) => {
      tint.copy(base).offsetHSL((R() - 0.5) * amt * 0.25, (R() - 0.5) * amt, (R() - 0.5) * amt * 1.4);
      mesh.setColorAt(i, tint);
    };
    const nearPan = (x, z, pad) => map.pans.some(p => Math.hypot(x - p.x, z - p.y) < p.r + pad);
    const nearRock = (x, z, pad) => map.obstacles.some(o => Math.hypot(x - o.x, z - o.y) < o.r + pad);
    const org = -MARGIN, span = world + MARGIN * 2;
    this.densityMeshes = [];
    this.blindHide = [];          // small detail that the blind view drops
    this.blindHidden = false;
    const chunked = (geo, mat, items, put, opts = {}) => {
      // only heavy types are worth splitting: each chunk costs a draw call per pass
      const CH = opts.grid || 1, cs = span / CH;
      const ci = v => Math.max(0, Math.min(CH - 1, Math.floor((v - org) / cs)));
      const buckets = new Map();
      for (const it of items) {
        const k = ci(it.x) + ci(it.z) * CH;
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push(it);
      }
      const out = [];
      for (const list of buckets.values()) {
        const m = new THREE.InstancedMesh(geo, mat, list.length);
        list.forEach((it, i) => put(m, i, it));
        m.computeBoundingSphere();
        if (opts.shadow) { m.castShadow = true; m.receiveShadow = true; onLayer1(m); }
        if (opts.receive) m.receiveShadow = true;
        if (opts.detail) { detail(m); this.blindHide.push(m); }
        if (opts.density) { m.userData.total = list.length; this.densityMeshes.push(m); }
        g.add(m);
        out.push(m);
      }
      return out;
    };

    // boulders: 3 noise-displaced variants
    const rockGeo = (v, detailLevel) => {
      let ge = new THREE.IcosahedronGeometry(1, detailLevel);
      ge.deleteAttribute('normal'); ge.deleteAttribute('uv');
      ge = mergeVertices(ge);
      const p = ge.attributes.position;
      const ao = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const n = fbm3(x * 1.3 + v * 10, y * 1.3, z * 1.3, 4);
        const k = 0.72 + n * 0.6;
        p.setXYZ(i, x * k, (y < 0 ? y * 0.45 : y) * k, z * k);
        // cavity AO: pushed-in areas and the base where the rock meets the sand are darker
        const a = Math.min(1, 0.45 + n * 0.75) * (0.6 + 0.4 * Math.min(1, Math.max(0, y + 0.35) * 1.6));
        ao[i * 3] = ao[i * 3 + 1] = ao[i * 3 + 2] = a;
      }
      ge.setAttribute('color', new THREE.BufferAttribute(ao, 3));
      ge.computeVertexNormals();
      return ge;
    };
    const rockBase = new THREE.Color(1, 1, 1);
    const rocks = map.obstacles.filter(o => o.kind === 'rock');
    for (let v = 0; v < 3; v++) {
      const list = rocks.filter((o, i) => i % 3 === v).map(o => ({ ...o, z: o.y, tint: R() }));
      if (!list.length) continue;
      const put = (m, i, o) => {
        setM(m, i, o.x, this.heightAt(o.x, o.y) - o.h * 0.15, o.y, o.r * 1.08, o.h, o.r * 1.08, o.rot);
        tint.copy(rockBase).offsetHSL((o.tint - 0.5) * 0.03, (o.tint - 0.5) * 0.15, (o.tint - 0.5) * 0.18);
        m.setColorAt(i, tint);
      };
      chunked(rockGeo(v, low ? 2 : 3), this.mat.rock, list, put, { shadow: true });
    }

    // spires: lathe profile (hoodoo with a cap), strata and noise displacement
    const prof = new THREE.SplineCurve([
      new THREE.Vector2(1.0, 0), new THREE.Vector2(0.92, 0.1), new THREE.Vector2(0.7, 0.28), new THREE.Vector2(0.56, 0.5),
      new THREE.Vector2(0.5, 0.66), new THREE.Vector2(0.6, 0.78), new THREE.Vector2(0.98, 0.87), new THREE.Vector2(0.92, 0.95),
      new THREE.Vector2(0.45, 1.0), new THREE.Vector2(0.01, 1.01),
    ]).getPoints(low ? 24 : 48);
    const spireVariants = [0, 1].map(v => {
      let ge = new THREE.LatheGeometry(prof, low ? 14 : 28);
      ge.deleteAttribute('normal'); ge.deleteAttribute('uv');
      ge = mergeVertices(ge, 1e-4);
      const p = ge.attributes.position, ao = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const n = fbm3(x * 2.2 + v * 7, y * 5, z * 2.2, 4);
        const strata = Math.sin(y * 34 + n * 3);
        const k = 0.85 + n * 0.35 + strata * 0.035;
        p.setXYZ(i, x * k, y, z * k);
        // strata grooves and the shaded neck under the cap get darker
        const neck = Math.exp(-(((y - 0.7) / 0.12) ** 2));
        const a = (0.62 + n * 0.5 + strata * 0.08) * (1 - neck * 0.3) * (0.7 + 0.3 * Math.min(1, y * 5));
        ao[i * 3] = ao[i * 3 + 1] = ao[i * 3 + 2] = Math.min(1, a);
      }
      ge.setAttribute('color', new THREE.BufferAttribute(ao, 3));
      ge.computeVertexNormals();
      return ge;
    });
    const spires = map.obstacles.filter(o => o.kind === 'spire');
    spireVariants.forEach((ge, v) => {
      const list = spires.filter((o, i) => i % 2 === v).map(o => ({ ...o, z: o.y }));
      chunked(ge, this.mat.rock, list, (m, i, o) => {
        setM(m, i, o.x, this.heightAt(o.x, o.y) - 8, o.y, o.r * 1.1, o.h, o.r * 1.1, o.rot);
        jitter(m, i, rockBase, 0.14);
      }, { shadow: true });
    });

    // fossil rib arches: instanced half-torus ribs plus vertebrae
    const ribList = [], vertList = [];
    for (const a of map.arches) {
      const dir = new THREE.Vector2(Math.cos(a.rot), Math.sin(a.rot));
      for (let i = 0; i < a.ribs; i++) {
        const tt = i / (a.ribs - 1) - 0.5;
        ribList.push({ x: a.x + dir.x * tt * a.len, z: a.y + dir.y * tt * a.len, s: a.span * (1 - tt * tt * 1.4) * 0.5, rot: a.rot, lean: tt * 0.5 });
      }
      for (let i = 0; i < a.ribs * 3; i++) {
        const tt = i / (a.ribs * 3 - 1) - 0.5;
        vertList.push({ x: a.x + dir.x * tt * a.len * 1.15, z: a.y + dir.y * tt * a.len * 1.15, s: 12 * (1 - tt * tt * 1.5), ry: R() * 6 });
      }
    }
    const boneBase = new THREE.Color(1, 1, 1);
    chunked(new THREE.TorusGeometry(1, 0.055, low ? 6 : 10, low ? 24 : 48, Math.PI), this.mat.bone, ribList, (m, i, r) => {
      setM(m, i, r.x, this.heightAt(r.x, r.z) - r.s * 0.08, r.z, r.s, r.s * 1.25, r.s, -r.rot + Math.PI / 2, r.lean, 0);
      jitter(m, i, boneBase, 0.1);
    }, { shadow: true });
    chunked(new THREE.IcosahedronGeometry(1, 1), this.mat.bone, vertList, (m, i, v) => {
      setM(m, i, v.x, this.heightAt(v.x, v.z) + v.s * 0.2, v.z, v.s, v.s * 0.7, v.s * 1.2, v.ry);
      jitter(m, i, boneBase, 0.1);
    }, { receive: true });

    // crystal clusters around each pan rim, each crystal a slightly different cyan
    const crystals = [];
    for (const p of map.pans) {
      const n = Math.floor(p.r * 0.3);
      for (let i = 0; i < n; i++) {
        const a = R() * Math.PI * 2, d = p.r + 4 + R() * 26;
        crystals.push({ x: p.x + Math.cos(a) * d, z: p.y + Math.sin(a) * d, a, s: 3 + R() * 9, ry: R() * 6, t: R() });
      }
    }
    // Separate seed keeps the surrounding rocks and vegetation fixed across tiers.
    const scatter = rng(map.seed ^ 0xa421);
    const roots = crystals.length;
    for (let i = 0; i < roots; i++) {
      const root = crystals[i];
      for (let j = 0; j < 3; j++) {
        const a = root.a + (scatter() - 0.5) * Math.PI;
        const d = root.s * (0.42 + scatter() * 0.85);
        const s = root.s * (0.25 + scatter() * 0.48);
        if (scatter() < this.P.pebbles) {
          crystals.push({ x: root.x + Math.cos(a) * d, z: root.z + Math.sin(a) * d,
            a, s, ry: a + j, t: root.t });
        }
      }
    }
    const crystalBase = new THREE.Color(1, 1, 1);
    chunked(new THREE.OctahedronGeometry(1, 0).scale(0.35, 1.6, 0.35), this.mat.crystal, crystals, (m, i, c) => {
      setM(m, i, c.x, this.heightAt(c.x, c.z), c.z, c.s, c.s, c.s, c.ry, Math.sin(c.a) * 0.5, -Math.cos(c.a) * 0.5);
      tint.copy(crystalBase).offsetHSL((c.t - 0.5) * 0.12, 0, (c.t - 0.5) * 0.2);
      m.setColorAt(i, tint);
    }, { detail: true });

    // thousands of pebbles and scrub, scattered procedurally
    const pebbles = [], scrubs = [], grass = [];
    const area = world + 600;
    for (let i = 0; i < 4200; i++) {
      const x = R() * area - 300, z = R() * area - 300;
      if (nearPan(x, z, 30) || nearRock(x, z, 6)) continue;
      if (R() > vnoise(x * 0.006, z * 0.006) * 1.4) continue;
      pebbles.push({ x, z, s: 1.5 + R() * R() * 7, ry: R() * 6 });
    }
    for (let i = 0; i < 900; i++) {
      const x = R() * area - 300, z = R() * area - 300;
      if (nearPan(x, z, 60) || nearRock(x, z, 20)) continue;
      scrubs.push({ x, z, s: 6 + R() * 10, ry: R() * 6 });
    }
    // dry grass only grows along dune crests, where the wind leaves seeds
    for (let i = 0; i < 9000 && grass.length < 1100; i++) {
      const x = R() * area - 300, z = R() * area - 300;
      const h = this.heightAt(x, z);
      if (h < 22 || x < -100 || z < -100 || x > world + 100 || z > world + 100) continue;
      if (nearPan(x, z, 80) || nearRock(x, z, 14)) continue;
      grass.push({ x, z, s: 12 + R() * 12, ry: R() * 6, h });
    }
    // pebbles are tiny and number in the thousands: a displaced 20-triangle rock is plenty
    const pebbleGeo = new THREE.IcosahedronGeometry(1, 0);
    { const p = pebbleGeo.attributes.position;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 0.75 + fbm3(x * 2, y * 2, z * 2, 2) * 0.5; p.setXYZ(i, x * k, y * k, z * k); }
      pebbleGeo.computeVertexNormals(); }
    const pebbleBase = new THREE.Color(1, 1, 1);
    chunked(pebbleGeo, this.mat.pebble, pebbles, (m, i, p) => {
      setM(m, i, p.x, this.heightAt(p.x, p.z) - p.s * 0.2, p.z, p.s, p.s * 0.6, p.s, p.ry);
      jitter(m, i, pebbleBase, 0.25);
    }, { detail: true, receive: true, density: true, grid: 4 });
    const twig = new THREE.ConeGeometry(0.08, 1, 4).translate(0, 0.5, 0);
    const parts = [];
    for (let k = 0; k < 7; k++) {
      const c = twig.clone();
      c.rotateZ(0.35 + (k % 3) * 0.2); c.rotateY(k * 0.9); c.scale(1, 0.7 + (k % 2) * 0.5, 1);
      parts.push(c);
    }
    chunked(mergeGeometries(parts), this.mat.scrub, scrubs, (m, i, s) => {
      setM(m, i, s.x, this.heightAt(s.x, s.z) - 1, s.z, s.s, s.s, s.s, s.ry);
      jitter(m, i, pebbleBase, 0.2);
    }, { detail: true, density: true });
    chunked(this.geo.grassTuft, this.mat.grass, grass, (m, i, t) => {
      setM(m, i, t.x, t.h - 0.5, t.z, t.s, t.s * (0.8 + R() * 0.6), t.s, t.ry);
      jitter(m, i, pebbleBase, 0.3);
    }, { detail: true, density: true, grid: 4 });

    this.building = true;
    this.setQuality(this.quality);
    this.building = false;
    this.warmUp();
  }

  // Compile every shader the match can need up front: one of each pooled effect is shown for a
  // single offscreen frame (main, shadow and sun-depth passes), so nothing compiles mid-game
  // (first eruption, flare, thumper, skimmer, role switch).
  warmUp() {
    const r = this.renderer, at = this.camTarget, x = at.x, z = at.z;
    const shown = [];
    const show = o => { o.visible = true; shown.push(o); return o; };
    const disc = this.takeDisc(); this.placeDisc(disc, x, z); show(disc);
    const worm = this.takeWorm(); worm.position.set(x, this.heightAt(x, z), z); worm.scale.setScalar(40); show(worm);
    const skims = [0, 1, 2].map(h => { const sk = this.makeSkimmer('#ffffff', h); sk.grp.position.set(x + h * 40, 20, z); sk.grp.scale.setScalar(SKIM_R); sk.under.position.set(x, 2, z); for (const pl of sk.plumes) pl.visible = true; return sk; });
    this.flare(x, z); const fl = this.flares[this.flares.length - 1];
    fl.core.position.set(x, 60, z); fl.halo.position.set(x, 60, z);
    this.updateThumpers([[x, z, 50]], 0);
    this.ring(x, z, 50, '#ffffff', 0.5, 0.1);
    const inst = [this.mounds, this.necks, this.particleMesh, this.burrowGlow, this.pillars, this.shards, this.shardPools];
    const counts = inst.map(m => m.count);
    for (const m of inst) { m.count = 1; this.dummy0 = this.dummy0 || new THREE.Object3D(); this.dummy0.position.set(x, 10, z); this.dummy0.scale.setScalar(10); this.dummy0.updateMatrix(); m.setMatrixAt(0, this.dummy0.matrix); m.instanceMatrix.needsUpdate = true; }
    const glass = [this.glassCheap, this.reflector].filter(Boolean), glassVis = glass.map(g => g.visible);
    for (const g of glass) g.visible = g === this.glassCheap || !!this.P.mirror;
    const vis = this.blindHide.map(m => m.visible);
    for (const m of this.blindHide) m.visible = true;
    this.camera.position.copy(at).addScaledVector(CAM_OFFSET, 1.1); this.camera.lookAt(at); this.camera.updateMatrixWorld();
    this.sun.position.copy(at).addScaledVector(SUN_DIR, 2500); this.sun.target.position.copy(at); this.sun.target.updateMatrixWorld();
    this.lightCam.position.copy(at).addScaledVector(SUN_DIR, 3000); this.lightCam.lookAt(at); this.lightCam.updateMatrixWorld();
    this.shadowFrozen = false;
    const volActive = this.volActive;
    this.volActive = this.P.vol > 0; this.compositePass.uniforms.uVolOn.value = this.volActive ? 1 : 0;
    this.lightReady = false;
    // the shadow and sun-depth cameras briefly cover the whole map, so every caster's depth
    // variant (instanced, tinted, textured) is compiled too, not just the ones near the camera
    const sc = this.sun.shadow.camera, lc = this.lightCam, half = this.W / 2 + MARGIN, mid = this.v3.set(this.W / 2, 0, this.W / 2);
    const keepS = [sc.left, sc.right, sc.top, sc.bottom, sc.far], keepL = [lc.left, lc.right, lc.top, lc.bottom];
    sc.left = lc.left = -half * 1.5; sc.right = lc.right = half * 1.5; sc.top = lc.top = half * 1.5; sc.bottom = lc.bottom = -half * 1.5; sc.far = 9000;
    sc.updateProjectionMatrix(); lc.updateProjectionMatrix();
    this.sun.position.copy(mid).addScaledVector(SUN_DIR, 3000); this.sun.target.position.copy(mid); this.sun.target.updateMatrixWorld();
    lc.position.copy(mid).addScaledVector(SUN_DIR, 3000); lc.lookAt(mid); lc.updateMatrixWorld();
    try { r.compile(this.scene, this.camera); this.renderFrame(0); this.lightReady = false; this.renderFrame(0); } catch (e) { console.warn('warm-up', e); }
    [sc.left, sc.right, sc.top, sc.bottom, sc.far] = keepS; [lc.left, lc.right, lc.top, lc.bottom] = keepL;
    sc.updateProjectionMatrix(); lc.updateProjectionMatrix();
    this.volActive = volActive; this.compositePass.uniforms.uVolOn.value = volActive ? 1 : 0;
    this.blindHide.forEach((m, i) => { m.visible = vis[i]; });
    glass.forEach((g, i) => { g.visible = glassVis[i]; });
    inst.forEach((m, i) => { m.count = counts[i]; });
    // put everything back into its pool
    for (const o of shown) o.visible = false;
    this.discPool.push(disc); this.wormPool.push(worm);
    for (const sk of skims) { sk.role = 0; this.dropPlayer(-1, sk); }
    fl.on = false; fl.core.visible = fl.halo.visible = fl.pool.visible = false; fl.env = 0; this.flareLight.intensity = 0;
    this.updateThumpers(null, 0);
    for (const rr of this.ringPool) rr.mesh.visible = false;
    for (const p of this.particles) this.particlePool.push(p);
    this.particles.length = 0;
    this.flash = 0;
    this.volFresh = true;
  }

  // ------------------------------------------------------------ skimmers
  makeSkimmer(color, hullType = 0) {
    // reuse a pooled model of this hull: disposing materials would release their shader
    // programs, and the next skimmer would then stall on a recompile
    const pool = this.skimPool || (this.skimPool = [[], [], []]);
    const old = pool[hullType % 3].pop();
    if (old) {
      old.hullMat.color.set(color);
      old.glowCol.set(color).lerp(this.tmpCol.setRGB(1, 0.7, 0.4), 0.5);
      old.under.material.color.set(color).multiplyScalar(0.9);
      old.grp.visible = old.under.visible = true;
      old.x = old.z = old.a = old.bank = old.turn = old.trailT = 0; old.init = false; old.alive = true;
      return old;
    }
    const grp = new THREE.Group();
    const hullMat = new THREE.MeshPhysicalMaterial({
      color, map: this.tex.hull.map, normalMap: this.tex.hull.normalMap, roughnessMap: this.tex.hull.roughnessMap,
      metalnessMap: this.tex.hull.metalnessMap, metalness: 1, roughness: 1, clearcoat: 0.6, clearcoatRoughness: 0.25,
    });
    const hull = new THREE.Mesh(this.geo[['hull', 'hull1', 'hull2'][hullType % 3]], hullMat);
    const canopy = new THREE.Mesh(this.geo.canopy, this.mat.canopy);
    const engMat = this.mat.engine || (this.mat.engine = new THREE.MeshStandardMaterial({ color: 0x2a2a30, metalness: 0.9, roughness: 0.35 }));
    const glowCol = new THREE.Color(color).lerp(new THREE.Color(1, 0.7, 0.4), 0.5);
    const nozzleMat = new THREE.MeshBasicMaterial({ color: glowCol.clone().multiplyScalar(3) });
    grp.add(hull, canopy);
    grp.add(new THREE.Mesh(this.geo.strips[hullType % 3], nozzleMat));   // team-colour light strips (bloom)
    grp.add(new THREE.Mesh(this.geo.engines, engMat));
    grp.add(new THREE.Mesh(this.geo.nozzles, nozzleMat));
    const plume = new THREE.Mesh(this.geo.plumes, this.mat.exhaust);
    grp.add(plume);
    const plumes = [plume];
    // only the hull casts shadows and blocks god rays: small parts aren't worth extra passes
    hull.castShadow = true; hull.layers.enable(1);
    hull.customDepthMaterial = this.depthMat.hull;
    hull.receiveShadow = true;
    const under = new THREE.Mesh(this.geo.glowPlane, new THREE.MeshBasicMaterial({
      map: this.tex.glow, color: new THREE.Color(color).multiplyScalar(0.9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.scene.add(grp, under);
    return { role: 0, hullType: hullType % 3, grp, hullMat, nozzleMat, glowCol, plumes, under, x: 0, z: 0, a: 0, R: SKIM_R, bank: 0, turn: 0,
      alive: true, trailT: 0, init: false };
  }

  dropPlayer(id, s) {
    if (s.role === 0) {
      s.grp.visible = s.under.visible = false;
      const pool = this.skimPool || (this.skimPool = [[], [], []]);
      if (pool[s.hullType].length < 8) pool[s.hullType].push(s);
      else { this.scene.remove(s.grp, s.under); s.hullMat.dispose(); s.nozzleMat.dispose(); s.under.material.dispose(); }
    }
    this.players.delete(id);
  }

  // ------------------------------------------------------------ effects
  burst(x, z, color, n = 40, power = 1) {
    const base = this.burstCol.set(color);
    const y = this.groundY(x, z);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = (120 + Math.random() * 260) * power;
      this.tmpCol.copy(base).offsetHSL(0, 0, (Math.random() - 0.5) * 0.2);
      this.spawnParticle(x, y + 5, z, Math.cos(a) * sp, (200 + Math.random() * 380) * power, Math.sin(a) * sp,
        1.2 + Math.random() * 0.8, 2 + Math.random() * 5, this.tmpCol);
      this.particles[this.particles.length - 1] && (this.particles[this.particles.length - 1].floor = y);
    }
  }
  shake(amount) { this.shakeAmt = Math.max(this.shakeAmt, amount); this.ca = Math.max(this.ca, Math.min(1, amount / 22)); }
  flashOnce(amount) { this.flash = Math.max(this.flash, amount); }

  // ground height, glass pans (at their current, cracked radius) are flat
  onGlass(x, z) {
    if (!this.map) return false;
    const pans = this.map.pans;
    for (let i = 0; i < pans.length; i++) {
      const pn = pans[i], r = pn.r * (PAN_S.value[i] ?? 1);
      if ((x - pn.x) ** 2 + (z - pn.y) ** 2 < r * r) return true;
    }
    return false;
  }
  groundY(x, z) { return this.onGlass(x, z) ? 0.6 : this.heightAt(x, z); }

  // ---- one-shot event effects (called by main.js on server events)
  warn(x, y) {
    let c = this.cracks.find(o => !o.on);
    if (!c) { c = { disc: this.takeDisc(), on: false }; this.cracks.push(c); }
    c.on = true; c.x = x; c.z = y; c.t = 0;
    this.placeDisc(c.disc, x, y);
    c.disc.visible = true;
  }

  interrupt(x, y) {
    for (const c of this.cracks) if (c.on && Math.hypot(c.x - x, c.z - y) < 2) {
      c.on = false; c.disc.visible = false;
    }
    this.ring(x, y, ERUPT_R, '#85f3f6', 0.4, 0.16);
  }

  erupt(x, y, hit) {
    this.burst(x, y, '#c8945a', 90, 1.4);
    this.burst(x, y, '#7a4e2c', 40, 0.8);
    if (hit) this.burst(x, y, '#ff5a3a', 34, 1.1);
    this.ring(x, y, ERUPT_R * 1.35, '#ffb070', 0.55, 0.22);
    this.ring(x, y, ERUPT_R * 2.6, '#ff7040', 0.95, 0.05);
    this.addGlow(x, y, 50, 4, 1.4, 0.4, 1.4, 1.1);
    this.addRipple(x, y, 1, 340, 2.2);                 // the shockwave, felt in the blind view
    if (this.blindV > 0.05) this.pillarPing(x, y, 1);
    for (const c of this.cracks) if (c.on && (c.x - x) ** 2 + (c.z - y) ** 2 < 120 * 120) c.t = Math.max(c.t, WINDUP + 0.1);
    this.ca = Math.max(this.ca, 0.6);
  }

  blink(x, y, tx, ty) {
    this.ring(x, y, 55, '#73fff4', 0.35, 0.15);
    this.ring(tx, ty, 82, '#b1fff7', 0.42, 0.1);
    this.burst(tx, ty, '#85fffe', 28, 0.45);
    for (let i = 1; i < 12; i++) {
      const f = i / 12;
      this.burst(x + (tx - x) * f, y + (ty - y) * f, '#9affff', 3, 0.14);
    }
  }

  eaten(x, y, color = '#ffffff') {
    this.burst(x, y, color, 50, 0.9);
    this.burst(x, y, '#b07a48', 30, 0.7);
    this.ring(x, y, 80, '#ff4a30', 0.7, 0.2);
    this.addRipple(x, y, 1, 220, 1.8);
  }

  flare(x, y) {
    let f = this.flares.find(o => !o.on);
    if (!f) {
      const core = new THREE.Mesh(this.geo.flareCore || (this.geo.flareCore = new THREE.IcosahedronGeometry(4.5, 2)),
        new THREE.MeshBasicMaterial({ color: new THREE.Color() }));
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.tex.glow, color: new THREE.Color(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      const pool = new THREE.Mesh(this.geo.glowPlane, new THREE.MeshBasicMaterial({ map: this.tex.glow, color: new THREE.Color(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      core.frustumCulled = halo.frustumCulled = pool.frustumCulled = false;
      pool.layers.set(DETAIL);
      this.scene.add(core, halo, pool);
      f = { core, halo, pool, on: false };
      this.flares.push(f);
    }
    f.on = true; f.x = x; f.z = y; f.t = 0; f.sparkT = 0; f.gy = this.groundY(x, y);
    f.core.visible = f.halo.visible = f.pool.visible = true;
    const d = Math.hypot(x - this.camTarget.x, y - this.camTarget.z);
    if (d < 1400) this.flash = Math.max(this.flash, 0.6 * (1 - d / 1400));
    this.ring(x, y, 120, '#ffd8a0', 0.6, 0.1);
    for (let k = 0; k < 18; k++) {
      const a = Math.random() * 6.28, v = 40 + Math.random() * 120;
      this.spawnParticle(x, f.gy + 6, y, Math.cos(a) * v, 300 + Math.random() * 300, Math.sin(a) * v, 0.8, 3, this.emberCol);
    }
  }

  thump(x, y) {
    this.ring(x, y, 110, '#e8c890', 0.8, 0.1);
    this.burst(x, y, '#b08a5a', 16, 0.45);
  }

  pickup(x, y, big) {
    this.pickupFx(x, y, big);
    this.recentPicks.push({ x, y, t: this.time });
    if (this.recentPicks.length > 16) this.recentPicks.shift();
  }

  pickupFx(x, y, big) {
    this.ring(x, y, big ? 60 : 38, big ? '#ffd0f4' : '#c8faff', 0.4, 0.14);
    const fy = this.groundY(x, y) + 12;
    for (let k = 0; k < (big ? 14 : 7); k++) {
      const a = Math.random() * 6.28, v = 60 + Math.random() * 90;
      this.spawnParticle(x, fy, y, Math.cos(a) * v, 140 + Math.random() * 120, Math.sin(a) * v, 0.5, big ? 8 : 6, big ? this.flareBig : this.flareCol);
      this.particles[this.particles.length - 1].floor = fy - 14;
    }
  }

  // own burrower got flared: white-out, then a slow fade back to the dark
  blind(seconds = 3) { this.whiteDur = Math.max(0.4, seconds); this.whiteT = 0; }

  // last light: 0 = normal dusk, 1 = the sun on the horizon
  setDusk(d) { this.duskSet = true; this.duskTarget = Math.max(0, Math.min(1, d || 0)); }

  addGlow(x, z, lift, r, g, b, strength, life) {
    if (this.glows.length >= 6) this.glows.shift();
    this.glows.push({ x, y: this.groundY(x, z) + lift, z, r, g, b, s: strength, t: 0, life });
  }

  addRipple(x, z, s, maxR, life) {
    const R = this.rips;
    if (R.length >= MAX_RIP) {   // drop the faintest / oldest
      let wi = 0, wv = Infinity;
      for (let i = 0; i < R.length; i++) { const v = R[i].s * (1 - R[i].t / R[i].life); if (v < wv) { wv = v; wi = i; } }
      R.splice(wi, 1);
    }
    R.push({ x, z, s, maxR, life, t: 0 });
  }

  // ------------------------------------------------------------ per frame
  // ctx: { players: [{id,x,y,a,role,flags,crown}], shards: Map(id -> [x,y,v]), state, myId, myRole,
  //        roster, ripples: [{x,y,s}], rippleTick, follow, cinematic }
  render(dt, ctx) {
    this.time += dt;
    this.frameNo++;
    this.wind.value = this.time;
    if (!this.map) { this.renderIdle(dt); return; }
    const { players = [], shards, state, myId, roster = new Map() } = ctx;
    const myRole = ctx.cinematic ? 0 : (ctx.myRole | 0);
    const T = this.time;
    const k = 1 - Math.exp(-dt * 12);
    const dummy = this.dummy || (this.dummy = new THREE.Object3D());

    // ---- blind view cross-fade (being eaten flips it on with a death-grade pulse)
    if (this.lastRole === 0 && myRole === 1) this.roleFlip = 1;
    this.lastRole = myRole;
    this.roleFlip = (this.roleFlip || 0) * Math.exp(-dt * 1.2);
    this.blindV = (this.blindV || 0) + ((myRole === 1 ? 1 : 0) - (this.blindV || 0)) * (1 - Math.exp(-dt * 1.8));
    if (Math.abs(this.blindV - (myRole === 1 ? 1 : 0)) < 0.002) this.blindV = myRole === 1 ? 1 : 0;
    const B = this.blindV;
    BLIND.value = B;
    const blindHard = B > 0.5;
    if (blindHard !== this.blindHidden) {
      this.blindHidden = blindHard;
      for (const m of this.blindHide) m.visible = !blindHard;
    }

    // ---- last light and cracking pans
    const duskTarget = this.duskSet ? this.duskTarget : (state && state.ll ? 1 : 0);
    this.duskV = (this.duskV || 0) + (duskTarget - (this.duskV || 0)) * (1 - Math.exp(-dt * 0.8));
    const dusk = this.duskV;
    const pans = this.map.pans;
    let minS = 1;
    for (let i = 0; i < pans.length && i < MAX_PANS; i++) {
      const want = state && state.pr && state.pr[i] > 0 ? Math.min(1, Math.max(0.2, state.pr[i] / pans[i].r)) : 1;
      PAN_S.value[i] += (want - PAN_S.value[i]) * (1 - Math.exp(-dt * 6));
      minS = Math.min(minS, PAN_S.value[i]);
      if (this.panSpheres) this.panSpheres[i].radius = pans[i].r * PAN_S.value[i];
    }
    const crackT = Math.max(dusk, minS < 0.995 ? 1 : 0, state && state.ll ? 1 : 0);
    CRACK.value += (crackT - CRACK.value) * (1 - Math.exp(-dt * 1.5));

    // ---- players: skimmers get hull models, burrowers are handled by updateBurrowers
    const seen = this.seenSet || (this.seenSet = new Set());
    seen.clear();
    const burrowRows = this.burrowRows || (this.burrowRows = []);
    burrowRows.length = 0;
    const hideSkimmers = myRole === 1;
    let me = null;
    for (const p of players) {
      const { id, x, y, a: ang } = p;
      const flags = p.flags | 0, role = p.role | 0;
      seen.add(id);
      let s = this.players.get(id);
      if (s && s.role !== role) { this.dropPlayer(id, s); s = null; }
      if (role === 1) {
        if (!s) { s = { role: 1, grp: new THREE.Object3D(), x, z: y, a: ang, R: WORM_R }; s.grp.scale.setScalar(WORM_R); this.players.set(id, s); }
        s.x = x; s.z = y; s.a = ang; s.flags = flags; s.crown = p.crown;
        s.grp.position.set(x, this.heightAt(x, y), y);
        if (id === myId) {
          me = { x, z: y, R: WORM_R, s, role: 1 };
          // fallback if main.js doesn't call blind(): the blind flag's rising edge whites us out
          if ((flags & 16) && !this.myBlindFlag && !this.whiteDur) this.blind(3);
          this.myBlindFlag = !!(flags & 16);
        }
        burrowRows.push(p);
        continue;
      }
      const info = roster.get(id) || { color: '#ffffff', name: '', hull: 0 };
      if (!s) { s = this.makeSkimmer(info.color, info.hull || 0); this.players.set(id, s); }
      if (!s.init) { s.a = ang; s.init = true; s.trailT = 0; }
      let da = ang - s.a; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
      s.turn += (da / Math.max(dt, 1e-3) - s.turn) * k;
      s.a = ang;
      s.x = x; s.z = y; s.flags = flags; s.crown = p.crown;
      s.bank += (Math.max(-0.5, Math.min(0.5, -s.turn * 0.12)) - s.bank) * k;
      const R = SKIM_R;
      s.grp.visible = s.under.visible = !hideSkimmers;
      s.dash = flags & 1; s.boost = flags & 2;
      if (id === myId) me = { x: s.x, z: s.z, R, s, role: 0 };
      if (hideSkimmers) continue;
      const glass = this.onGlass(s.x, s.z);
      const gh = glass ? 0.6 : this.heightAt(s.x, s.z);
      const hx = this.heightAt(s.x + 12, s.z) - this.heightAt(s.x - 12, s.z);
      const hz = this.heightAt(s.x, s.z + 12) - this.heightAt(s.x, s.z - 12);
      s.grp.position.set(s.x, gh + R * 0.22 + Math.sin(T * 3 + id) * R * 0.04, s.z);
      s.grp.rotation.set(0, 0, 0);
      s.grp.rotateY(-s.a);
      const fx = Math.cos(s.a), fz = Math.sin(s.a);
      s.grp.rotateZ(Math.atan2(-(hx * fx + hz * fz), 24) * (glass ? 0 : 0.8));
      s.grp.rotateX(s.bank);
      s.grp.scale.setScalar(R * (s.dash ? 1.08 : 1));
      const hot = s.boost || s.dash;
      s.nozzleMat.color.copy(s.glowCol).multiplyScalar(s.dash ? 6 : hot ? 4 : 2.5 + Math.sin(T * 20 + id) * 0.3);
      for (const pl of s.plumes) {
        // stretch the merged plumes from the nozzle plane (x = -0.76), not from the hull centre
        const S = (s.dash ? 2.6 : 1.2) + Math.random() * 0.9, w = s.dash ? 1.4 : 1;
        pl.visible = !!hot; pl.scale.set(S, w, 1); pl.position.set(0.76 * (S - 1), 0.24 * (1 - w), 0);
        pl.material = s.dash ? this.mat.exhaustDash : this.mat.exhaust;
      }
      s.under.position.set(s.x, gh + 1.2, s.z);
      s.under.scale.setScalar(R * (hot ? 4.2 : 3.2));
      // sand spray behind moving skimmers (cheap, pooled particles)
      s.trailT -= dt;
      if (!glass && s.trailT <= 0 && this.P.pebbles > 0.5) {
        s.trailT = hot ? 0.03 : 0.09;
        const bx = s.x - fx * R * 0.9, bz = s.z - fz * R * 0.9;
        this.spawnParticle(bx + (Math.random() - 0.5) * R * 0.6, gh + 2, bz + (Math.random() - 0.5) * R * 0.6,
          -fx * 60 + (Math.random() - 0.5) * 80, 60 + Math.random() * 90, -fz * 60 + (Math.random() - 0.5) * 80,
          0.5 + Math.random() * 0.4, 1.5 + Math.random() * 2.5 * (R / 20), this.sandCol);
      }
    }
    const pilot = !this.reduceMotion && !hideSkimmers && me?.role === 0 ? me.s : null;
    this.ribbons.update(pilot && { id: myId, x: pilot.x, y: pilot.z, a: pilot.a, flags: pilot.flags },
      T, pilot && pilot.grp.position.y + SKIM_R * 0.24);
    for (const [id, s] of this.players) if (!seen.has(id)) this.dropPlayer(id, s);

    // ---- fuel pickups (hidden in the blind view)
    let n = 0;
    // pickup flares: a visible shard that vanished next to a skimmer was just collected
    // (skipped where main.js already reported the pickup)
    const vis = this.shardVis || (this.shardVis = new Map()), prevVis = this.shardPrev || (this.shardPrev = new Map());
    while (this.recentPicks.length && T - this.recentPicks[0].t > 0.6) this.recentPicks.shift();
    if (shards && prevVis.size && !blindHard) {
      let flares = 0;
      for (const [id, sh] of prevVis) {
        if (shards.has(id) || flares >= 10) continue;
        if (this.recentPicks.some(r => (r.x - sh[0]) ** 2 + (r.y - sh[1]) ** 2 < 60 * 60)) continue;
        for (const s of this.players.values()) {
          if (s.role === 0 && (s.x - sh[0]) ** 2 + (s.z - sh[1]) ** 2 < 140 * 140) { this.pickupFx(sh[0], sh[1], sh[2] >= 5); flares++; break; }
        }
      }
    }
    vis.clear();
    if (shards && !blindHard) {
      const C = this.shardCols;
      const cam = this.camTarget;
      for (const [shardId, sh] of shards) {
        if (n >= 2000) break;
        const x = sh[0], z = sh[1], v = sh[2];
        if (Math.abs(x - cam.x) > 1500 || Math.abs(z - cam.z) > 1300) continue;   // off screen
        vis.set(shardId, sh);
        const sz = v >= 5 ? 9 : v >= 2 ? 7 : 5;
        const ph = (x * 0.037 + z * 0.051) % 6.28;
        const gy = this.onGlass(x, z) ? 0.6 : this.cachedHeight(x, z);
        dummy.position.set(x, gy + sz * 1.6 + Math.sin(T * 2.2 + ph) * 2.5, z);
        dummy.rotation.set(0, T * 1.5 + ph, 0.25);
        dummy.scale.setScalar(sz);
        dummy.updateMatrix();
        this.shards.setMatrixAt(n, dummy.matrix);
        const ci = v >= 5 ? 2 : v >= 2 ? 1 : 0;
        this.shards.setColorAt(n, C[ci]);
        dummy.position.set(x, gy + 1.5, z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(sz * 7);
        dummy.updateMatrix();
        this.shardPools.setMatrixAt(n, dummy.matrix);
        this.shardPools.setColorAt(n, C[ci + 3]);
        n++;
      }
    }
    this.shardVis = prevVis; this.shardPrev = vis;   // swap: this frame's visible set becomes "previous"
    this.shards.count = this.shardPools.count = n;
    dirty(this.shards, n, true); dirty(this.shardPools, n, true);

    // ---- burrowers, ripples, thumpers, flares, cracks, rings
    this.updateBurrowers(burrowRows, myId, myRole, dt, ctx.sand);
    this.updateBreaches(ctx.sand?.breaches || []);
    this.updateHunt(ctx, me, myRole, dt);
    this.updateRipples(ctx, dt);
    this.updatePillars(dt);
    this.updateThumpers(myRole === 0 && state && state.th ? state.th : null, dt);
    this.updateFlares(dt);
    this.updateCracks(dt);
    this.updateRings(dt);

    // ---- particles (swap-remove, no allocations)
    const P = this.particles;
    let pc = 0;
    for (let i = 0; i < P.length;) {
      const p = P[i];
      p.life -= dt;
      if (p.life <= 0) { P[i] = P[P.length - 1]; P.pop(); this.particlePool.push(p); continue; }
      p.vy -= 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.y < p.floor) { p.y = p.floor; p.vy *= -0.25; p.vx *= 0.6; p.vz *= 0.6; }
      dummy.position.set(p.x, p.y, p.z); dummy.rotation.set(p.x, p.z, 0);
      dummy.scale.setScalar(p.s * Math.min(1, p.life * 2)); dummy.updateMatrix();
      this.particleMesh.setMatrixAt(pc, dummy.matrix); this.particleMesh.setColorAt(pc, p.c); pc++;
      i++;
    }
    this.particleMesh.count = pc;
    dirty(this.particleMesh, pc, true);

    // ---- camera
    if (ctx.cinematic) {
      const a = T * 0.05;
      this.v3.set(this.W / 2 + Math.cos(a) * 700, 0, this.W / 2 + Math.sin(a) * 700);
      this.camTarget.lerp(this.v3, 1 - Math.exp(-dt * 2));
    } else if (me) {
      this.v3.set(me.x, this.heightAt(me.x, me.z), me.z);
      // Steering is relative to screen centre. Follow the interpolated hull
      // directly, including the first frame after a spawn or camera cut.
      this.camTarget.copy(this.v3);
    } else if (ctx.follow) {
      this.v3.set(ctx.follow.x, this.heightAt(ctx.follow.x, ctx.follow.y), ctx.follow.y);
      this.camTarget.lerp(this.v3, 1 - Math.exp(-dt * 4));
    }
    // the hunger sees further (ripples come from far away)
    // Give skimmers time to read the next turn, especially in portrait.
    const skimZoom = Math.max(1.2, Math.min(2.4, 0.96 / this.camera.aspect));
    let zoom = me ? (me.role === 1 ? Math.max(1.26, skimZoom) : skimZoom) : 1.2;
    if (ctx.cinematic) zoom = 1.05;
    this.zoom = this.zoom === undefined ? zoom : this.zoom + (zoom - this.zoom) * (1 - Math.exp(-dt * 3));
    const cam = this.camera;
    cam.position.copy(this.camTarget).addScaledVector(CAM_OFFSET, this.zoom);
    if (ctx.cinematic) { cam.position.y -= 230; }
    this.shakeAmt *= Math.exp(-dt * 5);
    cam.position.x += (Math.random() - 0.5) * this.shakeAmt;
    cam.position.y += (Math.random() - 0.5) * this.shakeAmt;
    cam.lookAt(this.camTarget);
    cam.updateMatrixWorld();
    this.sky.position.copy(cam.position);

    // ---- sun: last light drops it towards the horizon and reddens it; the blind view kills it
    SUN_DIR.lerpVectors(SUN_DAY, SUN_DUSK, dusk).normalize();
    SUN_COLOR.lerpColors(SUN_COL_DAY, SUN_COL_DUSK, dusk);
    this.sun.color.copy(SUN_COLOR);
    this.sun.intensity = (4.2 - 1.1 * dusk) * (1 - 0.8 * B);
    this.hemi.intensity = 0.55 * (1 - 0.35 * dusk) * (1 - 0.75 * B);
    this.scene.environmentIntensity = 0.55 * (1 - 0.3 * dusk) * (1 - 0.85 * B);
    this.sky.material.uniforms.uDusk.value = dusk;
    this.glintUniform.value = this.P.glint * (1 - B) * (1 - 0.4 * dusk);
    this.mat.mound.color.setRGB(0.75, 0.53, 0.31).lerp(this.tmpCol.setRGB(0.05, 0.035, 0.03), B);
    this.mat.mound.emissive.setRGB(0.1 * B, 0.07 * B, 0.14 * B);

    // ---- fully blind: no visible sun, so skip the volumetric march, the sun-depth pass and
    // shadow-map redraws (the sun is frozen in place so the old map stays valid)
    const deepBlind = B >= 0.99;
    const volOn = this.P.vol > 0 && !deepBlind;
    if (volOn !== this.volActive) { this.volActive = volOn; this.volFresh = true; this.lightReady = false; this.compositePass.uniforms.uVolOn.value = volOn ? 1 : 0; }
    this.shadowFrozen = deepBlind;
    // ---- lights follow the action
    const focus = this.v3b.copy(this.camTarget); focus.z -= 150;
    if (!deepBlind) {
    this.sun.position.copy(focus).addScaledVector(SUN_DIR, 2500);
    this.sun.target.position.copy(focus);
    this.sun.target.updateMatrixWorld();
    this.lightCam.position.copy(focus).addScaledVector(SUN_DIR, 3000);
    this.lightCam.lookAt(focus);
    this.lightCam.updateMatrixWorld();
    this.lightCam.updateProjectionMatrix();
    }

    // ---- glass: real mirror only when a pan is on screen and the preset allows it
    this.projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    const panVisible = this.panSpheres && this.panSpheres.some(sp => this.frustum.intersectsSphere(sp));
    if (this.reflector) {
      // the blind view paints over the glass: skip the mirror pass there
      const mirror = !!(this.P.mirror && !blindHard);
      this.reflector.visible = !!(panVisible && mirror);
      this.glassCheap.visible = !!panVisible && !mirror;
      this.glassTime.value = T;
      if (panVisible) {
        // up to 8 skimmers, nearest to the camera focus first, drive the wakes
        const near = this.wakeList || (this.wakeList = []);
        near.length = 0;
        if (!hideSkimmers) for (const p of players) if (!(p.role | 0)) near.push(p);
        near.sort((a, b) =>
          ((a.x - this.camTarget.x) ** 2 + (a.y - this.camTarget.z) ** 2) - ((b.x - this.camTarget.x) ** 2 + (b.y - this.camTarget.z) ** 2));
        for (let i = 0; i < 8; i++) {
          const p = near[i], w = this.wakeData[i];
          if (!p) { w.w = 0; continue; }
          w.set(p.x, p.y, p.a, (p.flags & 1) ? 1.6 : (p.flags & 2) ? 1.25 : 0.85);
        }
        const gu = this.reflector.material.uniforms, mrt = this.reflector.getRenderTarget();
        gu.uNear.value = cam.near; gu.uFar.value = cam.far;
        gu.uTexel.value.set(1 / mrt.width, 1 / mrt.height);
        gu.uShimmer.value = this.quality === 'ultra' ? 1 : 0;
      }
    }

    // ---- labels: skimmers in the skimmer view, the pack in the blind view
    this.updateLabels(players, roster, myId, myRole);

    // ---- grading reacts to the game
    const gu = this.gradePass.uniforms;
    gu.uStorm.value = 0;
    this.flash *= Math.exp(-dt * 4);
    gu.uFlash.value = this.flash;
    // flared: white-out held briefly, then a slow fade
    if (this.whiteDur) {
      this.whiteT += dt;
      const hold = 0.25, f = this.whiteT < hold ? 1 : Math.max(0, 1 - (this.whiteT - hold) / (this.whiteDur - hold));
      gu.uWhite.value = Math.pow(f, 1.6);
      if (f <= 0) this.whiteDur = 0;
    } else gu.uWhite.value = 0;
    // moods: last light, victory (round end / results), the eaten moment, and the blind view
    const mw = this.moodW, ph = state && state.ph;
    mw.final = Math.min(1, dusk * 1.1);
    mw.storm = 0;
    mw.victory += ((ph === 'intermission' || ph === 'final' ? 1 : 0) - mw.victory) * k * 0.3;
    mw.death = Math.min(1, this.roleFlip * 0.9);
    mw.blind = B * 0.9;
    // re-baking the LUT costs ~100k lerps plus a texture upload: during fades do it at ~20 Hz
    if (this.frameNo % 3 === 0) this.moodLUT.update(mw);
    // chromatic aberration kicks on dash, eruptions and impacts (off for reduced motion)
    if (me && me.role === 0 && me.s.dash) this.ca = Math.max(this.ca, 0.55);
    this.ca *= Math.exp(-dt * 5);
    gu.uCA.value = this.reduceMotion ? 0 : this.ca;
    gu.uTime.value = T;
    const vu = this.volMat.uniforms;
    vu.uStorm.value = 0;
    vu.uStormOn.value = 0;
    vu.uDensity.value = 0.0005 * (1 + 0.35 * dusk) * (1 - 0.85 * B);
    vu.uSunCol.value.setRGB(1.0, 0.62 - 0.26 * dusk, 0.36 - 0.2 * dusk).multiplyScalar((15 - 2 * dusk) * (1 - 0.9 * B));
    // glowing things light the dust: flares (white-gold), erupting throats and eruptions (orange)
    let gi = 0;
    for (const f of this.flares) {
      if (gi >= 4 || !f.on || f.env < 0.02) continue;
      vu.uGlow.value[gi].set(f.core.position.x, f.core.position.y, f.core.position.z, 2.2 * f.env); vu.uGlowCol.value[gi++].setRGB(4, 2.4, 1.3);
    }
    for (const jaw of this.jaws) {
      if (gi >= 4) break;
      if (!jaw.visible) continue;
      const w = jaw.position;
      vu.uGlow.value[gi].set(w.x, w.y, w.z, 1.2);
      vu.uGlowCol.value[gi++].setRGB(4, 1.4, 0.4);
    }
    for (let i = this.glows.length - 1; i >= 0; i--) {
      const g = this.glows[i];
      g.t += dt;
      if (g.t >= g.life) { this.glows.splice(i, 1); continue; }
      if (gi >= 4) continue;
      vu.uGlow.value[gi].set(g.x, g.y, g.z, g.s * (1 - g.t / g.life)); vu.uGlowCol.value[gi++].setRGB(g.r, g.g, g.b);
    }
    // Keep danger signals first. Only the pilot lights their own exhaust,
    // so a burrower never sees a hidden player through the dust.
    if (volOn && !hideSkimmers && me && me.role === 0 && gi < 4) {
      const s = me.s;
      if (s.dash || s.boost) {
        const trail = me.R * (s.dash ? 2.1 : 1.4);
        vu.uGlow.value[gi].set(s.x - Math.cos(s.a) * trail, s.grp.position.y,
          s.z - Math.sin(s.a) * trail, s.dash ? 1.1 : 0.38);
        vu.uGlowCol.value[gi++].setRGB(2.6, 0.95, 0.24);
      }
    }
    for (; gi < 4; gi++) vu.uGlow.value[gi].w = 0;
    this.renderFrame(dt);
  }

  // ---- pooled particles
  spawnParticle(x, y, z, vx, vy, vz, life, size, color) {
    if (this.particles.length >= 800) return;
    const p = this.particlePool.pop() || { c: new THREE.Color() };
    p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz; p.life = life; p.s = size; p.floor = y - 2;
    p.c.copy(color);
    this.particles.push(p);
  }

  // expanding shockwave rings (eruptions, thumpers, pickups)
  ring(x, z, radius, color, life = 0.6, width = 0.12) {
    let r = this.ringPool.find(o => !o.mesh.visible);
    if (!r) {
      const mesh = new THREE.Mesh(this.geo.ring, new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { uT: { value: 0 }, uCol: { value: new THREE.Color() }, uW: { value: 0.12 } },
        vertexShader: 'varying vec2 vP; void main(){ vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: `varying vec2 vP; uniform float uT, uW; uniform vec3 uCol;
          void main(){ float d = length(vP); float r = uT;
            float a = smoothstep(uW, 0.0, abs(d - r)) * (1.0 - uT) + smoothstep(r, 0.0, d) * 0.15 * (1.0 - uT);
            if (d > 1.0) discard; gl_FragColor = vec4(uCol * a, a); }`,
      }));
      mesh.layers.set(DETAIL);
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      r = { mesh, t: 0, life: 1 };
      this.ringPool.push(r);
    }
    r.mesh.visible = true; r.t = 0; r.life = life;
    r.mesh.position.set(x, this.groundY(x, z) + 3, z);
    r.mesh.scale.setScalar(radius * 2);
    r.mesh.material.uniforms.uCol.value.set(color);
    r.mesh.material.uniforms.uW.value = width;
  }

  updateRings(dt) {
    for (const r of this.ringPool) {
      if (!r.mesh.visible) continue;
      r.t += dt / r.life;
      if (r.t >= 1) { r.mesh.visible = false; continue; }
      r.mesh.material.uniforms.uT.value = 1 - Math.pow(1 - r.t, 2.2);
    }
  }

  // ---- sonar ripples (blind view): one ring per entry per server tick, deduped per source
  updateRipples(ctx, dt) {
    const R = this.rips;
    const fresh = ctx.rippleTick !== undefined ? ctx.rippleTick !== this.ripTick : ctx.ripples !== this.ripArr;
    if (ctx.ripples && fresh) {
      this.ripTick = ctx.rippleTick; this.ripArr = ctx.ripples;
      for (const r of ctx.ripples) {
        const s = Math.max(0, Math.min(1, r.s));
        const near = 30 + (1 - s) * 70;
        let dup = false;
        for (const o of R) if (o.t < 0.5 && (o.x - r.x) ** 2 + (o.z - r.y) ** 2 < near * near) { dup = true; o.s = Math.max(o.s, 0.25 + s * 0.75); break; }
        if (!dup) {
          this.addRipple(r.x, r.y, 0.25 + s * 0.75, 80 + s * 220, 1.6 + s * 1.2);
          if (s > 0.6) this.pillarPing(r.x, r.y, s);
        }
      }
    }
    const U = RIPPLES.value;
    for (let i = R.length - 1; i >= 0; i--) { R[i].t += dt; if (R[i].t >= R[i].life) R.splice(i, 1); }
    for (let i = 0; i < MAX_RIP; i++) {
      const r = R[i];
      if (!r) { U[i].w = 0; continue; }
      const u = r.t / r.life;
      const rad = r.maxR * (1 - Math.pow(1 - u, 2.2));
      U[i].set(r.x, r.z, rad, r.s * Math.pow(1 - u, 1.4) * (1 + 1.8 * Math.exp(-r.t * 9)) * 1.15);
    }
  }

  // ---- the hunter's senses (blind view): own worm, eruption reach, prey tremors
  updateHunt(ctx, me, myRole, dt) {
    const T = this.time, B = this.blindV;
    const H = this.hunt || (this.hunt = { hot: 0, alpha: 0, wind: 0, trem: new Map() });
    const eR = ctx.eruptR > 0 ? ctx.eruptR : ERUPT_R;
    this.eruptR = eR;
    const mine = me && me.role === 1 ? this.burrowers.get(ctx.myId) : null;
    // in range: eases on fast ("strike now"), off a little slower so it doesn't flicker
    const hotT = myRole === 1 && ctx.inRange ? 1 : 0;
    H.hot += (hotT - H.hot) * (1 - Math.exp(-dt * (hotT > H.hot ? 22 : 8)));
    // windup progress 0..1: from main.js, else from our own windup flag
    let wp = 0;
    if (ctx.windup > 0) wp = Math.max(0, Math.min(1, 1 - ctx.windup / WINDUP));
    else if (ctx.windup === undefined && mine && mine.windT >= 0) wp = Math.min(1, mine.windT / WINDUP);
    H.wind = wp;
    H.alpha += ((mine ? 1 : 0) - H.alpha) * (1 - Math.exp(-dt * 6));
    if (mine) ME.value.set(me.x, me.z, mine.a, eR); else if (H.alpha < 0.01) ME.value.w = 0;
    MEFX.value.set(H.hot, H.wind, T, H.alpha * B);
    // body joints: walk back along the real path at a fixed spacing; straight back when idle
    if (mine) {
      const J = BODY.value, SP = 15, tr = mine.trail;
      let ax = me.x, az = me.z, rem = SP, ji = 1, i = tr.length - 1;
      J[0].set(ax, az);
      while (ji < 8 && i >= 0) {
        const bx = tr[i].x, bz = tr[i].z, L = Math.hypot(bx - ax, bz - az);
        if (L >= rem) { const t = rem / L; ax += (bx - ax) * t; az += (bz - az) * t; J[ji++].set(ax, az); rem = SP; }
        else { rem -= L; ax = bx; az = bz; i--; }
      }
      let dx = -Math.cos(mine.a), dz = -Math.sin(mine.a);
      if (ji >= 2) {
        const lx = J[ji - 1].x - J[ji - 2].x, lz = J[ji - 1].y - J[ji - 2].y, l = Math.hypot(lx, lz);
        if (l > 1e-3) { dx = lx / l; dz = lz / l; }
      }
      for (; ji < 8; ji++) J[ji].set(J[ji - 1].x + dx * SP, J[ji - 1].y + dz * SP);
    }
    // tremors: smooth each id between server updates, fade in/out over ~0.2 s
    const TM = H.trem, list = myRole === 1 && Array.isArray(ctx.tremors) ? ctx.tremors : null;
    for (const o of TM.values()) o.live = false;
    if (list) for (const t of list) {
      if (!t || !Number.isFinite(t.x) || !Number.isFinite(t.y)) continue;
      let o = TM.get(t.id);
      if (!o) { o = { x: t.x, z: t.y, s: 0, a: 0, tx: 0, tz: 0, ts: 0, live: false }; TM.set(t.id, o); }
      o.tx = t.x; o.tz = t.y; o.ts = Math.max(0, Math.min(1, +t.s || 0)); o.live = true;
    }
    const kp = 1 - Math.exp(-dt * 9), U = TREM.value;
    let ti = 0;
    for (const [id, o] of TM) {
      o.x += (o.tx - o.x) * kp; o.z += (o.tz - o.z) * kp; o.s += (o.ts - o.s) * kp;
      o.a = Math.max(0, Math.min(1, o.a + (o.live ? dt : -dt) / 0.2));
      if (!o.live && o.a <= 0) { TM.delete(id); continue; }
      if (ti < MAX_TREM) U[ti++].set(o.x, o.z, o.s, o.a * B);
    }
    for (; ti < MAX_TREM; ti++) U[ti].w = 0;
  }

  // ---- light pillars: loud ripples ping a short vertical beam so they read from far away
  pillarPing(x, z, s) {
    const L = this.pillarList;
    let p = L.find(o => o.t >= o.life);
    if (!p) { if (L.length >= 12) return; p = { x: 0, z: 0, s: 0, t: 0, life: 1 }; L.push(p); }
    p.x = x; p.z = z; p.s = s; p.t = 0; p.life = 0.9 + s * 0.4; p.y = this.groundY(x, z);
  }

  updatePillars(dt) {
    const M = this.pillars, dummy = this.dummy, col = this.tmpCol, B = this.blindV;
    let n = 0;
    for (const p of this.pillarList) {
      if (p.t >= p.life) continue;
      p.t += dt;
      const u = Math.min(1, p.t / p.life);
      if (u >= 1 || B < 0.05) continue;
      const rise = 1 - Math.pow(1 - Math.min(1, p.t / 0.18), 3);
      dummy.position.set(p.x, p.y - 4, p.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(5 + 5 * u, (140 + 120 * p.s) * rise, 5 + 5 * u);
      dummy.updateMatrix();
      M.setMatrixAt(n, dummy.matrix);
      const e = Math.pow(1 - u, 1.6) * p.s * B * 2.2;
      M.setColorAt(n++, col.setRGB(1.9 * e, 0.8 * e, 0.3 * e));
    }
    M.count = n;
    if (n) {
      M.instanceMatrix.clearUpdateRanges(); M.instanceMatrix.addUpdateRange(0, n * 16); M.instanceMatrix.needsUpdate = true;
      M.instanceColor.clearUpdateRanges(); M.instanceColor.addUpdateRange(0, n * 3); M.instanceColor.needsUpdate = true;
    }
  }

  // ---- thumpers (skimmer view): a post whose head pounds the sand every half second
  updateThumpers(list, dt) {
    const T = this.time;
    const L = list || [];
    while (this.thumpers.length < L.length) {
      const grp = new THREE.Group();
      const post = new THREE.Mesh(this.geo.thPost, this.mat.thMetal);
      const feet = new THREE.Mesh(this.geo.thFeet, this.mat.thMetal);
      const head = new THREE.Mesh(this.geo.thHead, this.mat.thMetal);
      const lamp = new THREE.Mesh(this.geo.flareCore || (this.geo.flareCore = new THREE.IcosahedronGeometry(4.5, 2)), this.mat.thLamp);
      lamp.scale.setScalar(0.5); lamp.position.y = 36;
      post.castShadow = head.castShadow = true;
      post.customDepthMaterial = head.customDepthMaterial = this.depthMat.front;
      grp.add(post, feet, head, lamp);
      this.scene.add(grp);
      grp.scale.setScalar(1.7);
      this.thumpers.push({ grp, head, lamp, ph: 0 });
    }
    this.thumpers.forEach((fx, i) => {
      const t = L[i];
      fx.grp.visible = !!t;
      if (!t) return;
      const [x, z, ttl] = t;
      const gy = this.groundY(x, z);
      fx.grp.position.set(x, gy - 1, z);
      const off = ((x * 0.013 + z * 0.007) % 1 + 1) % 1;
      const ph = (T * 2 + off) % 1;
      // slow wind-up, sharp drop
      const lift = ph < 0.8 ? sm(ph / 0.8) : 1 - ((ph - 0.8) / 0.2) ** 2;
      fx.head.position.y = 6 + lift * 22;
      fx.lamp.visible = ((T * 4) | 0) % 2 === 0 || ttl < 10;
      if (ph < fx.ph) {   // impact
        this.ring(x, z, 75, '#e2c49a', 0.5, 0.14);
        for (let k = 0; k < 6; k++) {
          const a = Math.random() * 6.28, v = 50 + Math.random() * 60;
          this.spawnParticle(x + Math.cos(a) * 10, gy + 2, z + Math.sin(a) * 10, Math.cos(a) * v, 80 + Math.random() * 60, Math.sin(a) * v, 0.5, 2 + Math.random() * 2, this.sandCol);
        }
      }
      fx.ph = ph;
    });
  }

  // ---- flares: rise, hang, fade; the strongest one drives the point light
  updateFlares(dt) {
    let best = null;
    for (const f of this.flares) {
      if (!f.on) continue;
      f.t += dt;
      const LIFE = 4.6;
      if (f.t >= LIFE) { f.on = false; f.core.visible = f.halo.visible = f.pool.visible = false; f.env = 0; continue; }
      f.env = Math.min(1, f.t * 5) * (f.t < 3.2 ? 1 : Math.max(0, 1 - (f.t - 3.2) / (LIFE - 3.2)));
      const flick = 0.85 + 0.15 * Math.sin(f.t * 41) * Math.sin(f.t * 17);
      const y = f.gy + 24 + 230 * (1 - Math.exp(-f.t * 1.5));
      f.core.position.set(f.x, y, f.z);
      f.core.material.color.setRGB(26, 14, 7).multiplyScalar(f.env * flick);
      f.halo.position.copy(f.core.position);
      f.halo.scale.setScalar(130 * (0.4 + 0.6 * f.env) * flick);
      f.halo.material.color.setRGB(2.4, 1.2, 0.55).multiplyScalar(f.env);
      f.pool.position.set(f.x, f.gy + 2, f.z);
      f.pool.scale.setScalar(650 * (0.5 + 0.5 * f.env));
      f.pool.material.color.setRGB(0.9, 0.5, 0.26).multiplyScalar(f.env * 0.22);
      f.sparkT -= dt;
      if (f.sparkT <= 0 && f.env > 0.2) {
        f.sparkT = 0.05;
        this.spawnParticle(f.x + (Math.random() - 0.5) * 8, y - 4, f.z + (Math.random() - 0.5) * 8,
          (Math.random() - 0.5) * 60, 40 + Math.random() * 60, (Math.random() - 0.5) * 60, 0.9, 1.6 + Math.random() * 1.5, this.emberCol);
      }
      if (!best || f.env > best.env) best = f;
    }
    const L = this.flareLight;
    if (best) { L.position.copy(best.core.position); L.intensity = 900 * best.env; } else L.intensity = 0;
  }

  // ---- transient warn cracks (from warn())
  updateCracks(dt) {
    for (const c of this.cracks) {
      if (!c.on) continue;
      c.t += dt;
      if (c.t > WINDUP + 0.3) { c.on = false; c.disc.visible = false; continue; }
      const u = c.disc.material.uniforms;
      u.uMode.value = 1; u.uProgress.value = Math.min(1, c.t / WINDUP); u.uTime.value = this.time;
      u.uFade.value = c.t > WINDUP ? Math.max(0, 1 - (c.t - WINDUP) / 0.3) : 1;
    }
  }

  // ---- burrower discs and worms are pooled; every burrower player borrows them as needed
  takeDisc() { return this.discPool.pop() || this.makeDisc(); }
  takeWorm() { return this.wormPool.pop() || this.makeWorm(); }

  placeDisc(disc, x, z) {
    const size = (ERUPT_R + 40) * 2;
    const d = disc.userData;
    disc.material.uniforms.uRad.value = ERUPT_R / (size / 2);
    if (Math.abs(d.cx - x) < 0.5 && Math.abs(d.cz - z) < 0.5) return;
    d.cx = x; d.cz = z;
    const p = disc.geometry.attributes.position, base = d.base;
    for (let v = 0; v < p.count; v++) {
      const wx = x + base[v * 2] * size, wz = z + base[v * 2 + 1] * size;
      p.setXYZ(v, wx, this.groundY(wx, wz) + 2.5, wz);
    }
    p.needsUpdate = true;
    disc.geometry.computeBoundingSphere();
  }

  updateBreaches(breaches) {
    let count = 0, heads = 0;
    const d = this.dummy;
    for (const b of breaches) {
      for (let i = 0; i < b.body.length; i++) {
        const p = b.body[i];
        if (p.height < -p.r * 1.5) continue;
        const h = this.heightAt(p.x, p.y) + p.height;
        if (i === 0) {
          const jaw = this.jaws[heads] || (this.jaws[heads] = this.takeWorm());
          heads++;
          jaw.visible = true;
          jaw.position.set(p.x, h, p.y);
          jaw.rotation.set(0, -b.a, -p.pitch, 'YXZ');
          jaw.scale.set(p.r, 36, p.r);
        } else if (count < this.necks.instanceMatrix.count) {
          d.position.set(p.x, h, p.y);
          d.rotation.set(0, -b.a, -p.pitch, 'YXZ');
          d.scale.set(p.r * 1.14, 15, p.r * 1.14);
          d.updateMatrix();
          this.necks.setMatrixAt(count++, d.matrix);
        }
      }
      if (b.impact) {
        this.burst(b.tx, b.ty, '#f7b765', 45, 0.68);
        this.ring(b.tx, b.ty, 86, '#ffc674', 0.46, 0.12);
      }
    }
    while (this.jaws.length > heads) {
      const jaw = this.jaws.pop();
      jaw.visible = false;
      this.wormPool.push(jaw);
    }
    d.rotation.set(0, 0, 0, 'XYZ');
    this.necks.count = count;
    dirty(this.necks, count, false);
  }

  updateBurrowers(rows, myId, myRole, dt, sand) {
    const T = this.time, dummy = this.dummy;
    const blindView = myRole === 1;
    const B = this.blindV;
    for (const fx of this.burrowers.values()) fx.seen = false;
    for (const b of rows) {
      let fx = this.burrowers.get(b.id);
      if (!fx) { fx = { trail: [], disc: null, windT: -1 }; this.burrowers.set(b.id, fx); }
      fx.seen = true;
      fx.x = b.x; fx.z = b.y; fx.a = b.a; fx.mine = b.id === myId; fx.crown = b.crown;
      const flags = b.flags | 0;
      const windup = !!(flags & 8), surfaced = !!(flags & 4);
      fx.windT = windup ? (fx.windT < 0 ? 0 : fx.windT + dt) : -1;
      const out = surfaced && !windup;
      // trail of the moving body (the blind view shows it as a bulge and glowing wake)
      const tr = fx.trail, last = tr[tr.length - 1];
      if (last && Math.hypot(last.x - b.x, last.z - b.y) > 600) tr.length = 0;
      if (!out && !windup && (!last || Math.hypot(last.x - b.x, last.z - b.y) > 14)) tr.push({ x: b.x, z: b.y, t: T });
      // windup crack (unless a warn() crack already marks this spot)
      let crackNear = blindView && fx.mine;      // our own windup is drawn by the closing reach ring
      for (let ci = 0; ci < this.cracks.length && !crackNear; ci++) { const c = this.cracks[ci]; crackNear = c.on && (c.x - b.x) ** 2 + (c.z - b.y) ** 2 < 70 * 70; }
      if (windup && !crackNear) {
        if (!fx.disc) fx.disc = this.takeDisc();
        this.placeDisc(fx.disc, b.x, b.y);
        const u = fx.disc.material.uniforms;
        u.uMode.value = 1; u.uProgress.value = Math.min(1, fx.windT / WINDUP); u.uTime.value = T; u.uFade.value = 1;
        fx.disc.visible = true;
      } else if (fx.disc) { fx.disc.visible = false; this.discPool.push(fx.disc); fx.disc = null; }
    }
    let mc = 0, gc = 0;
    if (!blindView && sand) for (const pt of sand.wake) {
      if (mc >= this.mounds.instanceMatrix.count) break;
      const s = pt.strength;
      if (s <= 0 || this.onGlass(pt.x, pt.y)) continue;
      const h = this.heightAt(pt.x, pt.y);
      const radius = 12 + 16 * s;
      dummy.position.set(pt.x, h - 7, pt.y);
      dummy.rotation.set(0, pt.x + pt.y, 0);
      dummy.scale.set(radius, 6 + 18 * s, radius * 0.88);
      dummy.updateMatrix();
      this.mounds.setMatrixAt(mc++, dummy.matrix);
      if (!pt.sprayed) {
        pt.sprayed = true;
        for (let j = 0; j < 5; j++) {
          const a = 2.4 * j + pt.x;
          this.spawnParticle(pt.x, h + 7, pt.y, Math.cos(a) * 110, 120 + Math.random() * 100,
            Math.sin(a) * 110, 0.45, 2 + Math.random() * 3, this.sandCol);
        }
      }
    }
    const G = this.burrowGlow, col = this.tmpCol;
    for (const [id, fx] of this.burrowers) {
      if (!fx.seen) {
        // Only the cached trail can outlive a visible hunter row.
        if (fx.disc) { fx.disc.visible = false; this.discPool.push(fx.disc); fx.disc = null; }
      }
      while (fx.trail.length && T - fx.trail[0].t > 2.6) fx.trail.shift();
      if (!fx.seen && !fx.trail.length) { this.burrowers.delete(id); continue; }
      if (!blindView || !fx.seen) continue;
      // ---- blind view: glowing under-sand body plus a mound-and-ember wake
      const mine = fx.mine;
      for (const pt of fx.trail) {
        if (mc >= 300 || gc >= 590) break;
        const age = (T - pt.t) / 2.6, s = (mine ? 20 : 19) * (1 - age * 0.75);
        const ph = pt.h === undefined ? (pt.h = this.heightAt(pt.x, pt.z)) : pt.h;
        dummy.position.set(pt.x, ph - s * 0.55, pt.z);
        dummy.rotation.set(0, 0, 0); dummy.scale.set(s, s * 0.6, s); dummy.updateMatrix();
        this.mounds.setMatrixAt(mc++, dummy.matrix);
        dummy.position.y = ph + 1.5;
        dummy.scale.setScalar(s * 3.2); dummy.updateMatrix();
        G.setMatrixAt(gc, dummy.matrix);
        const e = (1 - age) * (1 - age) * B;
        if (mine) col.setRGB(0.05 * e, 0.16 * e, 0.2 * e); else col.setRGB(0.4 * e, 0.16 * e, 0.75 * e);
        G.setColorAt(gc++, col);
      }
      if (gc >= 596) continue;
      const gy = this.heightAt(fx.x, fx.z) + 2;
      const beat = 0.85 + 0.15 * Math.pow(Math.max(0, Math.sin(T * (mine ? 5.5 : 4) + id)), 6) * 2;
      dummy.position.set(fx.x, gy, fx.z);
      dummy.rotation.set(0, -fx.a, 0);
      dummy.scale.set((mine ? 120 : 115) * beat, 1, (mine ? 120 : 72) * beat); dummy.updateMatrix();
      G.setMatrixAt(gc, dummy.matrix);
      // pack mates: violet glows (crown: gold), prey is warm red; you: a cool halo under the painted body
      if (mine) col.setRGB(0.08, 0.24, 0.3); else if (fx.crown) col.setRGB(1.6, 1.0, 0.25); else col.setRGB(0.8, 0.32, 1.5);
      G.setColorAt(gc++, col.multiplyScalar(B));
      if (mine) continue;
      dummy.scale.set(42, 1, 28); dummy.updateMatrix();
      G.setMatrixAt(gc, dummy.matrix);
      if (fx.crown) col.setRGB(2.4, 1.5, 0.4); else col.setRGB(1.3, 0.55, 2.2);
      col.multiplyScalar(B * beat);
      G.setColorAt(gc++, col);
    }
    this.mounds.count = mc;
    G.count = gc;
    dirty(this.mounds, mc, false);
    dirty(G, gc, true);
  }

  makeDisc() {
    const seg = 48;
    const geo = new THREE.PlaneGeometry(1, 1, seg, seg).rotateX(-Math.PI / 2);
    const base = new Float32Array(geo.attributes.position.count * 2);
    for (let i = 0; i < geo.attributes.position.count; i++) { base[i * 2] = geo.attributes.position.getX(i); base[i * 2 + 1] = geo.attributes.position.getZ(i); }
    const disc = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uMode: { value: 1 }, uProgress: { value: 0 }, uRad: { value: 0.8 }, uTime: { value: 0 }, uFade: { value: 1 } },
      vertexShader: 'varying vec2 vP; void main(){ vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vP; uniform float uMode, uProgress, uRad, uTime, uFade;
        float h(float n){ return fract(sin(n) * 43758.5453); }
        void main(){
          float d = length(vP); float a = atan(vP.y, vP.x);
          vec4 col = vec4(0.0);
          if (uMode < 0.5) {                                   // ripples
            float r = fract(d * 3.0 - uTime * 1.6);
            float ring = smoothstep(0.0, 0.15, r) * smoothstep(0.45, 0.15, r) * smoothstep(0.75, 0.2, d);
            col = vec4(vec3(0.18, 0.09, 0.04), ring * 0.55);
          } else {                                             // warning: the sand cracks open
            float rr = d / uRad;
            if (rr > 1.04) discard;
            float edge = smoothstep(0.94, 1.0, rr) * smoothstep(1.04, 1.0, rr);
            float dash = step(0.5, fract(a * 6.0 / 3.14159 + uTime * 0.6));
            float pulse = 0.5 + 0.5 * sin(uTime * (8.0 + uProgress * 22.0));
            float closing = 1.0 - uProgress;
            float inner = smoothstep(0.03, 0.0, abs(rr - closing));
            float crack = 0.0;
            for (int i = 0; i < 9; i++) {
              float ca = float(i) * 0.698 + h(float(i)) * 0.5;
              float wob = ca + sin(rr * 9.0 + float(i)) * 0.12;
              float dd = abs(sin(a - wob)) * rr;
              crack += smoothstep(0.018, 0.0, dd) * step(rr, uProgress * 1.1);
            }
            vec3 hot = vec3(3.5, 0.7, 0.2);
            col.rgb = vec3(0.6, 0.08, 0.03) * (0.25 + 0.35 * uProgress + 0.15 * pulse) + hot * edge * (0.6 + 0.4 * dash) + hot * crack * 0.8 + vec3(2.5, 1.6, 1.1) * inner;
            col.a = clamp(0.28 + 0.3 * uProgress + edge + crack + inner, 0.0, 1.0);
          }
          col.a *= uFade; col.rgb *= uFade;
          gl_FragColor = col;
        }`,
    }));
    disc.frustumCulled = false;
    disc.visible = false;
    disc.userData = { base, cx: NaN, cz: NaN };
    this.scene.add(disc);
    return disc;
  }

  // the burrower: ribbed body, tooth ring, molten throat
  makeWorm() {
    const worm = new THREE.Group();
    if (!this.geo.wormBody) {
      const body = new THREE.CylinderGeometry(1, 1.12, 1, 36, 30, true);
      const p = body.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i), k = 1 + Math.sin(y * 48) * 0.05 + fbm3(p.getX(i) * 2, y * 6, p.getZ(i) * 2, 3) * 0.12;
        p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k);
      }
      body.computeVertexNormals();
      this.geo.wormBody = body;
      this.geo.wormRim = new THREE.TorusGeometry(1.02, 0.1, 12, 48).rotateX(Math.PI / 2).translate(0, 0.5, 0);
      const tg = new THREE.CircleGeometry(0.86, 40, 0, Math.PI * 2);
      const tp = tg.attributes.position, c = new Float32Array(tp.count * 3);
      for (let i = 0; i < tp.count; i++) {
        const d = Math.min(1, Math.hypot(tp.getX(i), tp.getY(i)) / 0.86), kk = Math.pow(1 - d, 2.5);
        c.set([2.6 * kk + 0.02, 0.6 * kk, 0.12 * kk], i * 3);
      }
      tg.setAttribute('color', new THREE.BufferAttribute(c, 3));
      this.geo.wormThroat = tg.rotateX(-Math.PI / 2).translate(0, 0.3, 0);
    }
    worm.add(new THREE.Mesh(this.geo.wormBody, this.mat.fleshInner));
    worm.add(new THREE.Mesh(this.geo.wormRim, this.mat.flesh));
    const teeth = new THREE.InstancedMesh(this.geo.tooth || (this.geo.tooth = new THREE.ConeGeometry(0.07, 0.4, 6)), this.mat.bone, 30);
    const d = new THREE.Object3D();
    for (let i = 0; i < 30; i++) {
      const a = i / 30 * Math.PI * 2;
      d.position.set(Math.cos(a) * 0.9, 0.55, Math.sin(a) * 0.9);
      d.rotation.set(0, -a, 0); d.rotateZ(0.9);
      d.scale.set(1, 1 + (i % 3) * 0.25, 1);
      d.updateMatrix(); teeth.setMatrixAt(i, d.matrix);
    }
    worm.add(teeth);
    worm.add(new THREE.Mesh(this.geo.wormThroat, this.mat.maw));
    worm.traverse(o => {
      if (!o.isMesh) return;
      o.castShadow = true; o.layers.enable(1);
      o.customDepthMaterial = o.isInstancedMesh ? this.depthMat.teeth : o.material.side === THREE.DoubleSide ? this.depthMat.dbl : this.depthMat.front;
    });
    worm.visible = false;
    this.scene.add(worm);
    return worm;
  }

  updateLabels(players, roster, myId, myRole = 0) {
    const seen = this.labelSeen || (this.labelSeen = new Set());
    seen.clear();
    const v = this.v3;
    for (const p of players) {
      const id = p.id, s = this.players.get(id), role = p.role | 0;
      // skimmer view: skimmers only; blind view: the pack (no skimmers are ever labelled there)
      if (!s || role !== myRole || (id === myId && role === 0)) continue;
      seen.add(id);
      let el = this.labels.get(id);
      if (!el) { el = document.createElement('div'); el.className = 'label'; this.labelsEl.appendChild(el); this.labels.set(id, el); }
      const info = roster.get(id) || { name: '?' };
      const txt = `${p.crown ? '♛ ' : ''}${info.name || ''}`;
      if (el.textContent !== txt) el.textContent = txt;
      el.classList.toggle('mine', id === myId);
      el.classList.toggle('relic', !!p.crown);
      const lift = role === 0 ? s.grp.position.y + SKIM_R * 1.3 : this.heightAt(s.x, s.z) + 46;
      v.set(s.x, lift, s.z).project(this.camera);
      if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) { if (el.style.display !== 'none') el.style.display = 'none'; continue; }
      if (el.style.display) el.style.display = '';
      const op = role === 1 ? '0.75' : '';
      if (el._op !== op) { el._op = op; el.style.opacity = op; }
      const lx = ((v.x * 0.5 + 0.5) * innerWidth) | 0, ly = ((-v.y * 0.5 + 0.5) * innerHeight) | 0;
      if (el._lx !== lx || el._ly !== ly) { el._lx = lx; el._ly = ly; el.style.transform = `translate(-50%, -100%) translate(${lx}px, ${ly}px)`; }
    }
    for (const [id, el] of this.labels) if (!seen.has(id)) { el.remove(); this.labels.delete(id); }
  }

  // world position -> screen pixels (for floating numbers)
  toScreen(x, z, lift = 30) {
    const v = this.v3.set(x, this.heightAt(x, z) + lift, z).project(this.camera);
    if (v.z > 1) return null;
    return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight };
  }

  renderFrame(dt) {
    const r = this.renderer;
    // 1. sun depth for volumetrics (every frame on Ultra, every other frame otherwise)
    const every = this.P.lightEvery;
    if (this.volActive && every && (this.frameNo % every === 0 || !this.lightReady)) {
      this.lightReady = true;
      this.scene.overrideMaterial = this.depthOnly;
      const bg = this.scene.background; this.scene.background = null;
      r.setRenderTarget(this.lightRT);
      r.clear();
      r.render(this.scene, this.lightCam);
      this.scene.overrideMaterial = null;
      this.scene.background = bg;
    }
    // 2. main scene (the reflector renders its mirror pass during this)
    r.shadowMap.needsUpdate = this.P.shadow > 0 && !this.shadowFrozen;
    r.setRenderTarget(this.sceneRT);
    r.clear();
    r.render(this.scene, this.camera);
    // 3. volumetric light, reduced resolution
    if (this.volActive) {
    const u = this.volMat.uniforms;
    u.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    u.uViewInv.value.copy(this.camera.matrixWorld);
    u.uLightVP.value.multiplyMatrices(this.lightCam.projectionMatrix, this.lightCam.matrixWorldInverse);
    u.uCam.value.copy(this.camera.position);
    u.uTime.value = this.time;
    u.uFrame.value = this.frameNo % 4096;
    r.setRenderTarget(this.volRT);
    this.volQuad.render(r);
    // temporal resolve into the next history buffer
    const ru = this.volResolve.uniforms, prev = this.volHist[this.volCur], next = this.volHist[1 - this.volCur];
    ru.tCur.value = this.volRT.texture; ru.tHist.value = prev.texture;
    ru.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    ru.uViewInv.value.copy(this.camera.matrixWorld);
    ru.uPrevVP.value.copy(this.prevVP);
    ru.uFresh.value = this.volFresh ? 1 : 0;
    r.setRenderTarget(next);
    this.volResolveQuad.render(r);
    this.volCur = 1 - this.volCur;
    this.compositePass.uniforms.tVol.value = next.texture;
    this.prevVP.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.volFresh = false;
    const cu = this.compositePass.uniforms;
    cu.uNear.value = this.camera.near; cu.uFar.value = this.camera.far;
    }
    r.setRenderTarget(null);
    // 4. composite -> bloom -> grade -> FXAA
    this.composer.render(dt);
  }

  renderIdle(dt) {
    const r = this.renderer;
    r.setRenderTarget(null);
    r.setClearColor(0x000000, 0);
    r.clear();
  }

  // mouse position -> point on the ground (game coordinates)
  screenToGround(mx, my, out = {}) {
    this.ndc.set(mx / innerWidth * 2 - 1, -(my / innerHeight) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.camera);
    this.groundPlane.constant = -this.camTarget.y;
    if (!this.ray.ray.intersectPlane(this.groundPlane, this.v3b)) return null;
    out.x = this.v3b.x; out.y = this.v3b.z;
    return out;
  }
}
