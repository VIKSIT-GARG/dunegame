// Sandskimmers 3D renderer: "Glass Dunes at Dusk".
// Features: procedural instancing, procedural PBR textures, planar reflections on the
// glass pans, emissive bloom, ray-marched volumetric light through dust, color grading.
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
const SUN_DIR = new THREE.Vector3(-0.5, 0.42, -0.76).normalize();   // direction *towards* the sun
const SUN_COLOR = new THREE.Color(1.0, 0.68, 0.42);
const MARGIN = 1100;          // terrain beyond the arena edge
const CAM_OFFSET = new THREE.Vector3(0, 540, 380);

// Shader chunk: world-space triplanar texturing for instanced rocks (no UV seams)
function triplanar(material, scale) {
  material.onBeforeCompile = shader => {
    shader.uniforms.uTriScale = { value: scale };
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
        #endif`);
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
    this.trails = [];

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
      uniforms: { uSun: { value: SUN_DIR }, uSunCol: { value: SUN_COLOR } },
      vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); gl_Position.z = gl_Position.w; }`,
      fragmentShader: `varying vec3 vDir; uniform vec3 uSun; uniform vec3 uSunCol;
        void main(){
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 horizon = vec3(1.05, 0.52, 0.30) * 1.3;
          vec3 zenith = vec3(0.09, 0.13, 0.30);
          vec3 ground = vec3(0.35, 0.20, 0.13);
          vec3 c = h > 0.0 ? mix(horizon, zenith, pow(h, 0.45)) : mix(horizon, ground, pow(-h, 0.4));
          float s = max(dot(d, uSun), 0.0);
          c += uSunCol * (pow(s, 16.0) * 0.3 + pow(s, 120.0) * 0.8);
          c += uSunCol * smoothstep(0.9993, 0.9997, s) * 40.0;     // sun disc: blooms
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
            for (int k = 0; k < 4; k++) {        // relic and burrower throats light the dust around them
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
      uniforms: { tScene: { value: null }, tVol: { value: null }, tDepth: { value: null }, uVolOn: { value: 1 }, uFogOn: { value: 0 },
        uVolSize: { value: new THREE.Vector2(1, 1) }, uNear: { value: 1 }, uFar: { value: 10000 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D tScene, tVol, tDepth; uniform float uVolOn, uFogOn, uNear, uFar;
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
            c = mix(c, vec3(0.9, 0.55, 0.32), f * 0.55); }
          gl_FragColor = vec4(c, 1.0); }`,
    }, 'none');
    // ShaderPass clones its uniforms (render-target textures can't be cloned), so assign after
    this.compositePass.uniforms.tScene.value = this.sceneRT.texture;
    this.compositePass.uniforms.tVol.value = this.volHist[0].texture;
    this.compositePass.uniforms.tDepth.value = this.sceneRT.depthTexture;
    this.bloomPass = new DualBloomPass({ strength: 0.55, threshold: 1.05, knee: 0.7, levels: 6, dirt: makeLensDirt(256), dirtAmount: 0 });
    // grading: exposure, white balance and ACES tone mapping stay analytic (they need the HDR
    // range); everything after is one lookup into a 3D LUT blended from the current moods
    this.moodLUT = new MoodLUT();
    this.reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.ca = 0;
    this.moodW = { final: 0, storm: 0, victory: 0, death: 0 };
    this.gradePass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null }, tLUT: { value: null }, uExposure: { value: 1.0 },
        uWB: { value: new THREE.Vector3(1.03, 1.0, 0.95) }, uVignette: { value: 0.42 }, uGrain: { value: 0.035 },
        uTime: { value: 0 }, uStorm: { value: 0 }, uDeath: { value: 0 }, uFlash: { value: 0 }, uCA: { value: 0 },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `precision highp sampler3D;
        varying vec2 vUv; uniform sampler2D tDiffuse; uniform sampler3D tLUT;
        uniform float uExposure, uVignette, uGrain, uTime, uFlash, uCA;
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
          g *= 1.0 - uVignette * dot(q, q) * 2.0;
          g = mix(g, vec3(1.0, 0.75, 0.55), uFlash * 0.35);
          g += (hash(vUv * 1000.0 + fract(uTime) * 100.0) - 0.5) * uGrain;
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
    this.compositePass.uniforms.uVolOn.value = P.vol > 0 ? 1 : 0;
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
    if (P.tex > this.texSize) this.upgradeTextures(P.tex);
    this.resize();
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
    if (avgMs > target * 1.15) s = Math.max(0.6, s - 0.05);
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
      crystal: new THREE.MeshStandardMaterial({ color: 0x9fe6ee, roughness: 0.05, metalness: 0.1, emissive: 0x2aa8c0, emissiveIntensity: 0.6, envMapIntensity: 2.2 }),
      flesh: new THREE.MeshStandardMaterial({ color: 0x4a2a1e, roughness: 0.45, normalMap: t.rock.normalMap, normalScale: new THREE.Vector2(1.5, 1.5) }),
      fleshInner: new THREE.MeshStandardMaterial({ color: 0x4a2a1e, roughness: 0.45, normalMap: t.rock.normalMap, normalScale: new THREE.Vector2(1.5, 1.5), side: THREE.DoubleSide }),
      mound: new THREE.MeshStandardMaterial({ roughness: 1, color: 0xc0884f }),
      maw: new THREE.MeshBasicMaterial({ vertexColors: true }),
      exhaust: new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.4, 0.9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      // dashing plumes run white-hot so the bloom flares around them
      exhaustDash: new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 8, 4), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      shield: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 1.2, 1.6), transparent: true, opacity: 0.2, blending: THREE.AdditiveBlending, depthWrite: false }),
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
      shield: new THREE.SphereGeometry(1.45, 24, 16),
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

    // relic: a slowly turning glass-and-gold artifact with a light beam
    this.relic = new THREE.Group();
    this.relic.add(new THREE.Mesh(new THREE.OctahedronGeometry(16, 0), new THREE.MeshStandardMaterial({
      color: 0x221a10, metalness: 1, roughness: 0.2, emissive: new THREE.Color(2.4, 1.5, 0.35), emissiveIntensity: 1 })));
    this.relic.add(new THREE.Mesh(new THREE.TorusGeometry(24, 1.6, 8, 40), new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2, 0.6) })));
    this.relic.visible = false;
    this.scene.add(this.relic);
    this.relicBeam = new THREE.Mesh(new THREE.CylinderGeometry(10, 26, 700, 20, 1, true).translate(0, 350, 0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 1.1, 0.35), transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    this.relicBeam.visible = false;
    this.relicBeam.layers.set(DETAIL);
    this.scene.add(this.relicBeam);
    this.meteorFx = [];

    // sand burst particles
    this.particleMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0),
      new THREE.MeshStandardMaterial({ roughness: 0.9 }), 800);
    this.particleMesh.setColorAt(0, new THREE.Color());
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = 0;
    this.particleMesh.layers.set(DETAIL);
    this.scene.add(this.particleMesh);

    // burrower trail mounds
    this.mounds = onLayer1(new THREE.InstancedMesh(new THREE.SphereGeometry(1, 16, 10), this.mat.mound, 300));
    this.mounds.castShadow = this.mounds.receiveShadow = true;
    this.mounds.frustumCulled = false;
    this.mounds.count = 0;
    this.scene.add(this.mounds);
    this.burrowerFx = [];

    // storm wall
    this.storm = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 160, 1, true).translate(0, 0.5, 0), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vUv; uniform float uTime;
        float h(vec2 p){ return fract(sin(dot(p, vec2(41.1, 289.3))) * 43758.5); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
        void main(){
          vec2 p = vec2(vUv.x * 160.0, vUv.y * 6.0);
          float f = n(p + vec2(uTime * 3.0, -uTime * 0.6)) * 0.55 + n(p * 2.3 + vec2(uTime * 5.0, 0.0)) * 0.3 + n(p * 5.0 - uTime * 2.0) * 0.15;
          float a = smoothstep(1.0, 0.0, vUv.y) * (0.35 + f * 0.9);
          gl_FragColor = vec4(vec3(2.2, 0.85, 0.32) * a, a);
        }`,
    }));
    this.storm.frustumCulled = false;
    this.storm.visible = false;
    this.scene.add(this.storm);
  }

  // Sparkling grains: a sparse grid of tiny facets, each with its own random normal. A facet
  // flashes when it mirrors the sun into the camera, so glints twinkle as the view moves.
  sandGlints(material) {
    material.onBeforeCompile = sh => {
      sh.uniforms.uGlint = this.glintUniform;
      sh.uniforms.uSunDir = { value: SUN_DIR };
      sh.vertexShader = 'varying vec3 vGW;\n' + sh.vertexShader.replace('#include <worldpos_vertex>',
        '#include <worldpos_vertex>\n vGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = 'varying vec3 vGW;\nuniform float uGlint;\nuniform vec3 uSunDir;\n' + sh.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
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
    if (this.worldGroup) { this.scene.remove(this.worldGroup); this.worldGroup.traverse(o => o.geometry && o.geometry.dispose()); }
    if (this.reflector) { this.scene.remove(this.reflector); this.reflector.dispose(); this.reflector = null; }
    this.W = world; this.map = map; this.heightCache.clear();
    const g = this.worldGroup = new THREE.Group();
    this.scene.add(g);
    const R = rng(map.seed || 1);

    // terrain heightfield with PBR sand
    const size = world + MARGIN * 2, seg = 256;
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
    const discs = map.pans.map(p => {
      const c = new THREE.CircleGeometry(p.r, 96);
      const edge = new Float32Array(c.attributes.position.count);
      for (let i = 0; i < edge.length; i++) edge[i] = Math.hypot(c.attributes.position.getX(i), c.attributes.position.getY(i)) / p.r;
      c.setAttribute('aEdge', new THREE.BufferAttribute(edge, 1));
      c.translate(p.x, -p.y, 0);
      return c;
    });
    if (this.glassCheap) { this.scene.remove(this.glassCheap); this.glassCheap.geometry.dispose(); this.glassCheap = null; }
    this.panSpheres = map.pans.map(p => new THREE.Sphere(new THREE.Vector3(p.x, 0, p.y), p.r));
    if (discs.length) {
      const panGeo = mergeGeometries(discs);
      // cheap glass for Low/Medium: sky-tinted fresnel, no mirror pass
      this.glassCheap = new THREE.Mesh(panGeo.clone(), new THREE.ShaderMaterial({
        uniforms: { tNormal: { value: this.tex.glass }, uTime: this.glassTime, uWake: { value: this.wakeData } },
        vertexShader: `attribute float aEdge; varying vec3 vWorld; varying float vEdge;
          void main(){ vEdge = aEdge; vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: `uniform sampler2D tNormal; varying vec3 vWorld; varying float vEdge;
          ${WAKE_GLSL}
          void main(){
            vec3 n = texture2D(tNormal, vWorld.xz / 260.0 + vec2(uTime * 0.004, 0.0)).xyz * 2.0 - 1.0;
            vec2 wk = wakeSlope(vWorld.xz);
            vec3 V = normalize(cameraPosition - vWorld);
            float fres = 0.32 + 0.68 * pow(1.0 - max(V.y, 0.0), 4.0);
            vec3 sky = mix(vec3(1.05, 0.52, 0.30) * 1.1, vec3(0.09, 0.13, 0.30), 0.55 + n.x * 0.25 + (wk.x + wk.y) * 1.2);
            vec3 c = vec3(0.006, 0.016, 0.022) + sky * fres * vec3(0.42, 0.6, 0.68) * 0.6;
            // wake crests catch the low sun as thin ember lines
            vec3 Hn = normalize(vec3(-wk.x * 3.0, 1.0, -wk.y * 3.0));
            c += vec3(1.2, 0.62, 0.32) * pow(max(dot(reflect(-V, Hn), normalize(vec3(-0.5, 0.42, -0.76))), 0.0), 40.0) * length(wk) * 6.0;
            float rim = smoothstep(0.93, 1.0, vEdge);
            c = mix(c, vec3(1.4, 0.7, 0.35), rim * 0.65);
            c += vec3(0.25, 0.9, 1.1) * smoothstep(0.86, 0.95, vEdge) * (1.0 - rim) * 0.25;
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
            uShimmer: { value: 0 } },
          vertexShader: `uniform mat4 textureMatrix; attribute float aEdge;
            varying vec4 vUv; varying vec3 vWorld; varying float vEdge;
            void main(){ vUv = textureMatrix * vec4(position, 1.0); vEdge = aEdge;
              vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
              gl_Position = projectionMatrix * viewMatrix * w; }`,
          fragmentShader: `uniform vec3 color; uniform sampler2D tDiffuse, tNormal, tMirrorDepth;
            uniform float uNear, uFar, uShimmer; uniform vec2 uTexel;
            varying vec4 vUv; varying vec3 vWorld; varying float vEdge;
            ${WAKE_GLSL}
            float viewDist(vec2 uv) {
              float z = texture2D(tMirrorDepth, uv).x * 2.0 - 1.0;
              return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
            }
            void main(){
              vec2 nuv = vWorld.xz / 260.0;
              vec3 n = texture2D(tNormal, nuv + vec2(uTime * 0.004, 0.0)).xyz * 2.0 - 1.0;
              vec3 n2 = texture2D(tNormal, nuv * 2.7 - vec2(0.0, uTime * 0.006)).xyz * 2.0 - 1.0;
              vec2 dist = (n.xy + n2.xy * 0.5) * 0.018 + wakeSlope(vWorld.xz) * 0.03;
              // heat shimmer just inside the fused rim
              dist += uShimmer * smoothstep(0.78, 0.97, vEdge) * vec2(sin(vWorld.x * 0.08 + uTime * 5.0), cos(vWorld.z * 0.09 + uTime * 4.3)) * 0.006;
              vec2 ruv = vUv.xy / vUv.w + dist;
              // glossy reflection: the further the reflected surface is from the glass, the
              // wider the blur (crisp where a hull touches its reflection, soft for tall spires)
              float surf = length(cameraPosition - vWorld);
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
              float fres = 0.32 + 0.68 * pow(1.0 - max(V.y, 0.0), 4.0);   // dark volcanic glass
              vec3 base = vec3(0.006, 0.016, 0.022);
              vec3 c = (base + refl * fres * vec3(0.42, 0.6, 0.68)) * color;
              // wake crests catch the low sun as thin ember lines
              vec2 wk = wakeSlope(vWorld.xz);
              vec3 Hn = normalize(vec3(-wk.x * 3.0, 1.0, -wk.y * 3.0));
              c += vec3(1.2, 0.62, 0.32) * pow(max(dot(reflect(-V, Hn), normalize(vec3(-0.5, 0.42, -0.76))), 0.0), 40.0) * length(wk) * 6.0;
              float rim = smoothstep(0.93, 1.0, vEdge);
              c = mix(c, vec3(1.4, 0.7, 0.35), rim * 0.65);               // hot fused rim (blooms a little)
              c += vec3(0.25, 0.9, 1.1) * smoothstep(0.86, 0.95, vEdge) * (1.0 - rim) * 0.25;
              gl_FragColor = vec4(c, 1.0);
            }`,
        },
      });
      this.reflector.material.uniforms.color.value = new THREE.Color(1, 1, 1);
      const gu = this.reflector.material.uniforms;
      gu.tNormal.value = this.tex.glass;
      gu.uWake.value = this.wakeData;
      gu.uTime = this.glassTime;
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
        if (opts.detail) detail(m);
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
      chunked(rockGeo(v, 3), this.mat.rock, list, put, { shadow: true });
    }

    // spires: lathe profile (hoodoo with a cap), strata and noise displacement
    const prof = new THREE.SplineCurve([
      new THREE.Vector2(1.0, 0), new THREE.Vector2(0.92, 0.1), new THREE.Vector2(0.7, 0.28), new THREE.Vector2(0.56, 0.5),
      new THREE.Vector2(0.5, 0.66), new THREE.Vector2(0.6, 0.78), new THREE.Vector2(0.98, 0.87), new THREE.Vector2(0.92, 0.95),
      new THREE.Vector2(0.45, 1.0), new THREE.Vector2(0.01, 1.01),
    ]).getPoints(48);
    const spireVariants = [0, 1].map(v => {
      let ge = new THREE.LatheGeometry(prof, 28);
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
    chunked(new THREE.TorusGeometry(1, 0.055, 10, 48, Math.PI), this.mat.bone, ribList, (m, i, r) => {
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
    }, { detail: true, receive: true, density: true, grid: 2 });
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
    }, { detail: true, density: true, grid: 2 });

    this.setQuality(this.quality);
  }

  // ------------------------------------------------------------ skimmers
  makeSkimmer(color, hullType = 0) {
    const grp = new THREE.Group();
    const hullMat = new THREE.MeshPhysicalMaterial({
      color, map: this.tex.hull.map, normalMap: this.tex.hull.normalMap, roughnessMap: this.tex.hull.roughnessMap,
      metalnessMap: this.tex.hull.metalnessMap, metalness: 1, roughness: 1, clearcoat: 0.6, clearcoatRoughness: 0.25,
    });
    const hull = new THREE.Mesh(this.geo[['hull', 'hull1', 'hull2'][hullType % 3]], hullMat);
    const canopy = new THREE.Mesh(this.geo.canopy, this.mat.canopy);
    const engMat = new THREE.MeshStandardMaterial({ color: 0x2a2a30, metalness: 0.9, roughness: 0.35 });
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
    hull.receiveShadow = true;
    const shield = new THREE.Mesh(this.geo.shield, this.mat.shield);
    grp.add(shield);
    const relicMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), this.relic.children[0].material);
    relicMesh.position.set(-0.1, 1.1, 0);
    relicMesh.visible = false;
    grp.add(relicMesh);
    const ring = new THREE.Mesh(this.geo.ring, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uP: { value: 0 }, uTime: { value: 0 }, uCol: { value: new THREE.Color(color) } },
      vertexShader: 'varying vec2 vP; void main(){ vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vP; uniform float uP, uTime; uniform vec3 uCol;
        void main(){ float d = length(vP); if (d > 1.0) discard;
          float a = atan(vP.y, vP.x) / 6.28318 + 0.5;
          float band = smoothstep(0.8, 0.86, d) * smoothstep(1.0, 0.94, d);
          float fill = step(a, uP);
          vec3 c = mix(vec3(0.2, 0.5, 0.6) * 0.5, vec3(0.6, 2.2, 2.6), fill) * band;
          c += vec3(0.4, 1.2, 1.4) * smoothstep(0.8, 0.0, d) * 0.08 * (0.6 + 0.4 * sin(uTime * 8.0));
          gl_FragColor = vec4(c, band * (0.4 + fill * 0.6)); }`,
    }));
    ring.visible = false;
    ring.frustumCulled = false;
    this.scene.add(ring);
    const under = new THREE.Mesh(this.geo.glowPlane, new THREE.MeshBasicMaterial({
      map: this.tex.glow, color: new THREE.Color(color).multiplyScalar(0.9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.scene.add(grp, under);
    return { grp, hullMat, nozzleMat, glowCol, plumes, shield, under, ring, relicMesh, x: 0, z: 0, a: 0, s: 0, bank: 0, turn: 0,
      alive: false, trailT: 0, init: false };
  }

  // ------------------------------------------------------------ effects
  burst(x, z, color, n = 40, power = 1) {
    const base = this.burstCol.set(color);
    const y = this.heightAt(x, z);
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

  // ------------------------------------------------------------ per frame
  // ctx: { players: interpolated rows, shards: Map(id -> [x,y,v]), state: latest server state, myId, roster }
  render(dt, ctx) {
    this.time += dt;
    this.frameNo++;
    this.wind.value = this.time;
    if (!this.map) { this.renderIdle(dt); return; }
    const { players = [], shards, state, myId, roster } = ctx;
    const T = this.time;
    const k = 1 - Math.exp(-dt * 12);
    const dummy = this.dummy || (this.dummy = new THREE.Object3D());
    const radiusFor = s => 16 + Math.sqrt(Math.max(0, s)) * 2.3;
    const onGlassAt = (x, z) => { for (const pn of this.map.pans) if ((x - pn.x) ** 2 + (z - pn.y) ** 2 < pn.r * pn.r) return true; return false; };

    // ---- skimmers (positions arrive already interpolated / predicted)
    const seen = this.seenSet || (this.seenSet = new Set());
    seen.clear();
    let me = null;
    for (const p of players) {
      const { id, x, y, a: ang, shards: sh, alive, flags } = p;
      seen.add(id);
      const info = roster.get(id) || { color: '#ffffff', name: '', hull: 0 };
      let s = this.players.get(id);
      if (!s) { s = this.makeSkimmer(info.color, info.hull || 0); this.players.set(id, s); }
      if (!s.init) { s.s = sh; s.a = ang; s.init = true; }
      let da = ang - s.a; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
      s.turn += (da / Math.max(dt, 1e-3) - s.turn) * k;
      s.a = ang;
      s.x = x; s.z = y; s.s += (sh - s.s) * k;
      s.bank += (Math.max(-0.5, Math.min(0.5, -s.turn * 0.12)) - s.bank) * k;
      const R = radiusFor(s.s);
      const wasAlive = s.alive;
      s.alive = !!alive;
      s.grp.visible = s.under.visible = s.alive;
      s.dash = flags & 1; s.relic = flags & 2; s.boost = flags & 4; s.prot = flags & 8; s.bankP = (flags >> 4) / 15;
      if (id === myId) me = { x: s.x, z: s.z, R, alive: s.alive, s };
      if (!s.alive) { s.ring.visible = false; continue; }
      if (!wasAlive) s.trailT = 0;
      const glass = onGlassAt(s.x, s.z);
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
      s.nozzleMat.color.copy(s.glowCol).multiplyScalar(s.dash ? 14 : hot ? 9 : 2.5 + Math.sin(T * 20 + id) * 0.3);
      for (const pl of s.plumes) {
        // stretch the merged plumes from the nozzle plane (x = -0.76), not from the hull centre
        const S = (s.dash ? 2.6 : 1.2) + Math.random() * 0.9, w = s.dash ? 1.4 : 1;
        pl.visible = hot; pl.scale.set(S, w, 1); pl.position.set(0.76 * (S - 1), 0.24 * (1 - w), 0);
        pl.material = s.dash ? this.mat.exhaustDash : this.mat.exhaust;
      }
      s.shield.visible = !!s.prot;
      if (s.prot) this.mat.shield.opacity = 0.12 + 0.08 * Math.sin(T * 10);
      s.under.position.set(s.x, gh + 1.2, s.z);
      s.under.scale.setScalar(R * (hot ? 4.2 : 3.2));
      // relic carried above the hull
      s.relicMesh.visible = !!s.relic;
      if (s.relic) s.relicMesh.rotation.y = T * 2;
      // banking progress ring on the glass
      s.ring.visible = s.bankP > 0;
      if (s.ring.visible) {
        s.ring.position.set(s.x, 1.5, s.z);
        s.ring.scale.setScalar(R * 2.2);
        s.ring.material.uniforms.uP.value = s.bankP;
        s.ring.material.uniforms.uTime.value = T;
      }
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
    for (const [id, s] of this.players) if (!seen.has(id)) {
      this.scene.remove(s.grp, s.under, s.ring); s.hullMat.dispose(); s.nozzleMat.dispose(); s.under.material.dispose(); s.ring.material.dispose();
      this.players.delete(id);
    }

    // ---- shards
    let n = 0;
    // pickup flares: a visible shard that vanished next to a skimmer was just collected
    const vis = this.shardVis || (this.shardVis = new Map()), prevVis = this.shardPrev || (this.shardPrev = new Map());
    if (shards && prevVis.size) {
      let flares = 0;
      for (const [id, sh] of prevVis) {
        if (shards.has(id) || flares >= 10) continue;
        for (const s of this.players.values()) {
          if ((s.x - sh[0]) ** 2 + (s.z - sh[1]) ** 2 < 140 * 140) {
            const big = sh[2] >= 5;
            this.ring(sh[0], sh[1], big ? 60 : 38, big ? '#ffd0f4' : '#c8faff', 0.4, 0.14);
            const fy = (onGlassAt(sh[0], sh[1]) ? 0.6 : this.cachedHeight(sh[0], sh[1])) + 12;
            for (let k = 0; k < (big ? 14 : 7); k++) {
              const a = Math.random() * 6.28, v = 60 + Math.random() * 90;
              this.spawnParticle(sh[0], fy, sh[1], Math.cos(a) * v, 140 + Math.random() * 120, Math.sin(a) * v, 0.5, big ? 8 : 6, big ? this.flareBig : this.flareCol);
              this.particles[this.particles.length - 1].floor = fy - 14;
            }
            flares++;
            break;
          }
        }
      }
    }
    vis.clear();
    if (shards) {
      const C = this.shardCols;
      const cam = this.camTarget;
      for (const [shardId, sh] of shards) {
        if (n >= 2000) break;
        const x = sh[0], z = sh[1], v = sh[2];
        if (Math.abs(x - cam.x) > 1500 || Math.abs(z - cam.z) > 1300) continue;   // off screen
        vis.set(shardId, sh);
        const sz = v >= 5 ? 9 : v >= 2 ? 7 : 5;
        const ph = (x * 0.037 + z * 0.051) % 6.28;
        const gy = onGlassAt(x, z) ? 0.6 : this.cachedHeight(x, z);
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
    this.shards.instanceMatrix.needsUpdate = this.shardPools.instanceMatrix.needsUpdate = true;
    if (this.shards.instanceColor) this.shards.instanceColor.needsUpdate = true;
    if (this.shardPools.instanceColor) this.shardPools.instanceColor.needsUpdate = true;

    // ---- burrowers, relic, meteors, rings
    this.updateBurrowers(state, dt);
    this.updateEventFx(state, dt);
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
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;

    // ---- storm wall
    const stormStart = this.W * 0.72;
    const storming = state && state.ph === 'playing' && state.st < stormStart - 1;
    this.storm.visible = !!storming;
    if (storming) {
      this.storm.scale.set(state.st, 520, state.st);
      this.storm.position.set(this.W / 2, -40, this.W / 2);
      this.storm.material.uniforms.uTime.value = T;
    }

    // ---- camera
    if (ctx.cinematic) {
      const a = T * 0.05;
      this.v3.set(this.W / 2 + Math.cos(a) * 700, 0, this.W / 2 + Math.sin(a) * 700);
      this.camTarget.lerp(this.v3, 1 - Math.exp(-dt * 2));
    } else if (me) {
      this.v3.set(me.x, this.heightAt(me.x, me.z), me.z);
      // follow tightly: the skimmer is already smooth, so lag here only adds felt latency
      this.camTarget.lerp(this.v3, 1 - Math.exp(-dt * 14));
    } else if (ctx.follow) {
      this.v3.set(ctx.follow.x, this.heightAt(ctx.follow.x, ctx.follow.y), ctx.follow.y);
      this.camTarget.lerp(this.v3, 1 - Math.exp(-dt * 4));
    }
    let zoom = me ? Math.min(1.7, 1 + (me.R - 16) / 90) : 1.2;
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

    // ---- lights follow the action
    const focus = this.v3b.copy(this.camTarget); focus.z -= 150;
    this.sun.position.copy(focus).addScaledVector(SUN_DIR, 2500);
    this.sun.target.position.copy(focus);
    this.sun.target.updateMatrixWorld();
    this.lightCam.position.copy(focus).addScaledVector(SUN_DIR, 3000);
    this.lightCam.lookAt(focus);
    this.lightCam.updateMatrixWorld();
    this.lightCam.updateProjectionMatrix();

    // ---- glass: real mirror only when a pan is on screen and the preset allows it
    this.projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    const panVisible = this.panSpheres && this.panSpheres.some(sp => this.frustum.intersectsSphere(sp));
    if (this.reflector) {
      this.reflector.visible = !!(panVisible && this.P.mirror);
      this.glassCheap.visible = !!panVisible && !this.P.mirror;
      this.glassTime.value = T;
      if (panVisible) {
        // up to 8 skimmers, nearest to the camera focus first, drive the wakes
        const near = players.filter(p => p.alive).sort((a, b) =>
          ((a.x - this.camTarget.x) ** 2 + (a.y - this.camTarget.z) ** 2) - ((b.x - this.camTarget.x) ** 2 + (b.y - this.camTarget.z) ** 2));
        for (let i = 0; i < 8; i++) {
          const p = near[i], w = this.wakeData[i];
          if (!p) { w.w = 0; continue; }
          w.set(p.x, p.y, p.a, (p.flags & 1) ? 1.6 : (p.flags & 4) ? 1.25 : 0.85);
        }
        const gu = this.reflector.material.uniforms, mrt = this.reflector.getRenderTarget();
        gu.uNear.value = cam.near; gu.uFar.value = cam.far;
        gu.uTexel.value.set(1 / mrt.width, 1 / mrt.height);
        gu.uShimmer.value = this.quality === 'ultra' ? 1 : 0;
      }
    }

    // ---- labels
    this.updateLabels(players, roster, myId);

    // ---- grading reacts to the game
    const gu = this.gradePass.uniforms;
    const meOutside = me && storming && Math.hypot(me.x - this.W / 2, me.z - this.W / 2) > state.st;
    gu.uStorm.value += ((meOutside ? 0.85 : storming ? 0.3 : 0) - gu.uStorm.value) * k * 0.5;
    gu.uDeath.value += ((me && !me.alive && state && state.ph === 'playing' ? 1 : 0) - gu.uDeath.value) * k * 0.6;
    this.flash *= Math.exp(-dt * 4);
    gu.uFlash.value = this.flash;
    // moods: final minute, storm, victory (results screen) and death blend into the LUT
    const mw = this.moodW, playing = state && state.ph === 'playing';
    mw.final += ((playing && state.tm <= 60 ? 1 : 0) - mw.final) * k * 0.25;
    mw.storm = Math.min(1, gu.uStorm.value / 0.85);
    mw.victory += ((state && state.ph === 'intermission' ? 1 : 0) - mw.victory) * k * 0.3;
    mw.death = gu.uDeath.value;
    this.moodLUT.update(mw);
    // chromatic aberration kicks on dash, eruptions and impacts (off for reduced motion)
    if (me && me.s.dash) this.ca = Math.max(this.ca, 0.55);
    this.ca *= Math.exp(-dt * 5);
    gu.uCA.value = this.reduceMotion ? 0 : this.ca;
    gu.uTime.value = T;
    const vu = this.volMat.uniforms;
    vu.uStorm.value = gu.uStorm.value;
    vu.uCenter.value.set(this.W / 2, this.W / 2);
    vu.uStormOn.value += ((storming ? 1 : 0) - vu.uStormOn.value) * k * 0.5;
    if (state) vu.uStormR.value = state.st;
    // glowing things light the dust: the relic (gold) and erupting burrower throats (orange)
    let gi = 0;
    if (this.relic.visible) { vu.uGlow.value[gi].set(this.relic.position.x, this.relic.position.y, this.relic.position.z, 0.9); vu.uGlowCol.value[gi++].setRGB(3, 2, 0.6); }
    for (const fx of this.burrowerFx) {
      if (gi >= 4) break;
      if (fx.worm.visible && fx.lastState === 'erupt') { vu.uGlow.value[gi].set(fx.worm.position.x, this.heightAt(fx.worm.position.x, fx.worm.position.z) + 40, fx.worm.position.z, 1.2); vu.uGlowCol.value[gi++].setRGB(4, 1.4, 0.4); }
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

  // expanding shockwave rings (sand pulse, meteor impacts, banking)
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
    r.mesh.position.set(x, (this.map && this.map.pans.some(pn => Math.hypot(x - pn.x, z - pn.y) < pn.r) ? 0.6 : this.heightAt(x, z)) + 3, z);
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

  updateEventFx(state, dt) {
    const T = this.time;
    // relic lying on the sand
    const rel = state && state.rel;
    this.relic.visible = !!(rel && !rel[2]);
    if (this.relic.visible) {
      const gy = this.heightAt(rel[0], rel[1]);
      this.relic.position.set(rel[0], gy + 26 + Math.sin(T * 2) * 5, rel[1]);
      this.relic.rotation.set(0.3, T * 1.2, 0);
      this.relicBeam.position.set(rel[0], gy, rel[1]);
      this.relicBeam.material.opacity = 0.35 + 0.15 * Math.sin(T * 4);
      // a heartbeat: the gold ring surges every ~2 s and the bloom swells with it
      const beat = Math.pow(Math.max(0, Math.sin(T * 3.1)), 12);
      this.relic.children[1].material.color.setRGB(3, 2, 0.6).multiplyScalar(1 + beat * 2.5);
    }
    this.relicBeam.visible = this.relic.visible;
    // meteor impact markers
    const met = (state && state.met) || [];
    for (let i = 0; i < this.meteorFx.length || i < met.length; i++) {
      if (!this.meteorFx[i]) this.meteorFx.push(this.makeMeteorFx());
      const fx = this.meteorFx[i], m = met[i];
      fx.marker.visible = fx.rock.visible = !!m;
      if (!m) continue;
      const gy = this.heightAt(m[0], m[1]);
      fx.marker.position.set(m[0], gy + 3, m[1]);
      fx.marker.material.uniforms.uP.value = Math.max(0, 1 - m[2] / 1.6);
      fx.marker.material.uniforms.uTime.value = T;
      // the falling rock streaks in from the sun side during the last second
      const tl = Math.max(0, m[2]);
      fx.rock.visible = tl < 1.2;
      if (fx.rock.visible) {
        const h = tl / 1.2;
        fx.rock.position.set(m[0] - SUN_DIR.x * 1800 * h, gy + 1800 * h + 10, m[1] - SUN_DIR.z * 1800 * h);
        fx.rock.rotation.set(T * 4, T * 3, 0);
      }
    }
  }

  makeMeteorFx() {
    const marker = new THREE.Mesh(this.geo.ring, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uP: { value: 0 }, uTime: { value: 0 } },
      vertexShader: 'varying vec2 vP; void main(){ vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vP; uniform float uP, uTime;
        void main(){ float d = length(vP); if (d > 1.0) discard;
          float edge = smoothstep(0.9, 0.97, d) * smoothstep(1.0, 0.97, d);
          float inner = smoothstep(0.03, 0.0, abs(d - (1.0 - uP)));
          float cross = (smoothstep(0.03, 0.0, abs(vP.x)) + smoothstep(0.03, 0.0, abs(vP.y))) * step(d, 0.25);
          float pulse = 0.6 + 0.4 * sin(uTime * (10.0 + uP * 20.0));
          vec3 c = vec3(2.6, 1.2, 0.5) * (edge * pulse + inner + cross) + vec3(0.5, 0.15, 0.05) * 0.4;
          gl_FragColor = vec4(c, clamp(edge + inner + cross + 0.12, 0.0, 1.0)); }`,
    }));
    marker.scale.setScalar(180);
    marker.layers.set(DETAIL);
    marker.frustumCulled = false;
    const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(14, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 1.6, 0.5) }));
    this.scene.add(marker, rock);
    return { marker, rock };
  }

  updateBurrowers(state, dt) {
    const T = this.time, dummy = this.dummy;
    const list = state && state.b ? state.b : [];
    while (this.burrowerFx.length < list.length) this.burrowerFx.push(this.makeBurrowerFx());
    let mc = 0;
    this.burrowerFx.forEach((fx, i) => {
      const b = list[i];
      fx.disc.visible = fx.worm.visible = !!b;
      if (!b) { this.trails[i] = []; return; }
      const [x, z, st, rad, , , timer] = b;
      // trail of mounds (instanced)
      const tr = this.trails[i] || (this.trails[i] = []);
      const last = tr[tr.length - 1];
      if (last && Math.hypot(last.x - x, last.z - z) > 600) tr.length = 0;
      if ((!last || Math.hypot(last.x - x, last.z - z) > 16) && st === 'roam') tr.push({ x, z, t: T });
      while (tr.length && T - tr[0].t > 2.2) tr.shift();
      for (const pt of tr) {
        if (mc >= 300) break;
        const age = (T - pt.t) / 2.2, s = 30 * (1 - age * 0.7);
        dummy.position.set(pt.x, this.heightAt(pt.x, pt.z) - s * 0.55, pt.z);
        dummy.rotation.set(0, 0, 0); dummy.scale.set(s, s * 0.6, s); dummy.updateMatrix();
        this.mounds.setMatrixAt(mc++, dummy.matrix);
      }
      // ground fx: ripples while roaming, glowing cracks while about to erupt
      const u = fx.disc.material.uniforms;
      const size = (rad + 40) * 2;
      u.uMode.value = st === 'warn' ? 1 : st === 'roam' ? 0 : 2;
      u.uProgress.value = st === 'warn' ? 1 - timer / 1.9 : 0;
      u.uRad.value = rad / (size / 2);
      u.uTime.value = T;
      fx.disc.visible = st === 'warn' || st === 'roam';
      if (fx.disc.visible && (Math.abs(fx.cx - x) > 0.5 || Math.abs(fx.cz - z) > 0.5 || fx.size !== size)) {
        fx.cx = x; fx.cz = z; fx.size = size;
        const p = fx.disc.geometry.attributes.position, base = fx.base;
        for (let v = 0; v < p.count; v++) {
          const wx = x + base[v * 2] * size, wz = z + base[v * 2 + 1] * size;
          const onGlass = this.map.pans.some(pn => Math.hypot(wx - pn.x, wz - pn.y) < pn.r);
          p.setXYZ(v, wx, (onGlass ? 0.6 : this.heightAt(wx, wz)) + 2.5, wz);
        }
        p.needsUpdate = true;
        fx.disc.geometry.computeBoundingSphere();
      }
      // the burrower itself rises out of the ground
      let rise = 0;
      if (st === 'erupt') rise = Math.min(1, (1 - timer / 0.9) * 3.5);
      else if (st === 'rest') rise = Math.max(0, timer / 1.2 * 1.3 - 0.3);
      fx.worm.visible = rise > 0.01;
      if (fx.worm.visible) {
        const H = rad * 1.9, gh = this.heightAt(x, z);
        fx.worm.position.set(x, gh - H * 1.05 + H * rise, z);
        fx.worm.scale.set(rad * 0.62, H, rad * 0.62);
        fx.worm.rotation.set(Math.sin(T * 2 + i) * 0.06, T * 0.4, Math.cos(T * 1.7) * 0.06);
      }
      if (st === 'erupt' && fx.lastState !== 'erupt') { this.burst(x, z, '#c8945a', 70, 1.3); }
      fx.lastState = st;
    });
    this.mounds.count = mc;
    this.mounds.instanceMatrix.needsUpdate = true;
  }

  makeBurrowerFx() {
    const seg = 48;
    const geo = new THREE.PlaneGeometry(1, 1, seg, seg).rotateX(-Math.PI / 2);
    const base = new Float32Array(geo.attributes.position.count * 2);
    for (let i = 0; i < geo.attributes.position.count; i++) { base[i * 2] = geo.attributes.position.getX(i); base[i * 2 + 1] = geo.attributes.position.getZ(i); }
    const disc = new THREE.Mesh(geo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uMode: { value: 0 }, uProgress: { value: 0 }, uRad: { value: 0.8 }, uTime: { value: 0 } },
      vertexShader: 'varying vec2 vP; void main(){ vP = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vP; uniform float uMode, uProgress, uRad, uTime;
        float h(float n){ return fract(sin(n) * 43758.5453); }
        void main(){
          float d = length(vP); float a = atan(vP.y, vP.x);
          vec4 col = vec4(0.0);
          if (uMode < 0.5) {                                   // ripples
            float r = fract(d * 3.0 - uTime * 1.6);
            float ring = smoothstep(0.0, 0.15, r) * smoothstep(0.45, 0.15, r) * smoothstep(0.75, 0.2, d);
            col = vec4(vec3(0.18, 0.09, 0.04), ring * 0.55);
          } else {                                             // warning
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
          gl_FragColor = col;
        }`,
    }));
    disc.frustumCulled = false;
    this.scene.add(disc);

    // the burrower: ribbed body, tooth ring, molten throat
    const worm = new THREE.Group();
    const body = new THREE.CylinderGeometry(1, 1.12, 1, 36, 30, true);
    const p = body.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i), k = 1 + Math.sin(y * 48) * 0.05 + fbm3(p.getX(i) * 2, y * 6, p.getZ(i) * 2, 3) * 0.12;
      p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k);
    }
    body.computeVertexNormals();
    worm.add(new THREE.Mesh(body, this.mat.fleshInner));
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.1, 12, 48).rotateX(Math.PI / 2).translate(0, 0.5, 0), this.mat.flesh);
    worm.add(rim);
    const teeth = new THREE.InstancedMesh(new THREE.ConeGeometry(0.07, 0.4, 6), this.mat.bone, 30);
    const d = new THREE.Object3D();
    for (let i = 0; i < 30; i++) {
      const a = i / 30 * Math.PI * 2;
      d.position.set(Math.cos(a) * 0.9, 0.55, Math.sin(a) * 0.9);
      d.rotation.set(0, -a, 0); d.rotateZ(0.9);
      d.scale.set(1, 1 + (i % 3) * 0.25, 1);
      d.updateMatrix(); teeth.setMatrixAt(i, d.matrix);
    }
    worm.add(teeth);
    // molten throat: glowing core fading to black at the rim (only the core blooms)
    const tg = new THREE.CircleGeometry(0.86, 40, 0, Math.PI * 2);
    { const p = tg.attributes.position, c = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const d = Math.min(1, Math.hypot(p.getX(i), p.getY(i)) / 0.86), k = Math.pow(1 - d, 2.5);
        c.set([2.6 * k + 0.02, 0.6 * k, 0.12 * k], i * 3);
      }
      tg.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
    const throat = new THREE.Mesh(tg.rotateX(-Math.PI / 2).translate(0, 0.3, 0), this.mat.maw);
    worm.add(throat);
    worm.traverse(o => { if (o.isMesh) { o.castShadow = true; o.layers.enable(1); } });
    worm.visible = false;
    this.scene.add(worm);
    return { disc, worm, base, cx: NaN, cz: NaN, size: 0, lastState: null };
  }

  updateLabels(players, roster, myId) {
    const seen = this.labelSeen || (this.labelSeen = new Set());
    seen.clear();
    const v = this.v3;
    for (const p of players) {
      const id = p.id, s = this.players.get(id);
      if (!s || !p.alive) continue;
      seen.add(id);
      let el = this.labels.get(id);
      if (!el) { el = document.createElement('div'); el.className = 'label'; this.labelsEl.appendChild(el); this.labels.set(id, el); }
      const info = roster.get(id) || { name: '?' };
      const txt = `${p.flags & 2 ? '◆ ' : ''}${info.name} · ${p.shards}`;
      if (el.textContent !== txt) el.textContent = txt;
      el.classList.toggle('mine', id === myId);
      el.classList.toggle('relic', !!(p.flags & 2));
      const R = s.grp.scale.x;
      v.set(s.x, s.grp.position.y + R * 1.3, s.z).project(this.camera);
      if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) { if (el.style.display !== 'none') el.style.display = 'none'; continue; }
      if (el.style.display) el.style.display = '';
      el.style.transform = `translate(-50%, -100%) translate(${((v.x * 0.5 + 0.5) * innerWidth) | 0}px, ${((-v.y * 0.5 + 0.5) * innerHeight) | 0}px)`;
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
    if (this.P.vol > 0 && every && (this.frameNo % every === 0 || !this.lightReady)) {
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
    r.shadowMap.needsUpdate = this.P.shadow > 0;
    r.setRenderTarget(this.sceneRT);
    r.clear();
    r.render(this.scene, this.camera);
    // 3. volumetric light, reduced resolution
    if (this.P.vol > 0) {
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
