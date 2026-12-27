// Sandskimmers 3D renderer: "Glass Dunes at Dusk".
// Features: procedural instancing, procedural PBR textures, planar reflections on the
// glass pans, emissive bloom, ray-marched volumetric light through dust, color grading.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeSand, makeRock, makeHull, makeGlassNormal, makeGlow } from './textures.js';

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
    this.camTarget = new THREE.Vector3(1300, 0, 1300);
    this.time = 0;
    this.shakeAmt = 0;
    this.flash = 0;
    this.quality = 'high';
    this.labels = new Map();
    this.players = new Map();
    this.heightCache = new Map();
    this.particles = [];
    this.trails = [];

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
    this.volRT = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });

    this.volMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: this.sceneRT.depthTexture }, tLight: { value: this.lightRT.depthTexture },
        uProjInv: { value: new THREE.Matrix4() }, uViewInv: { value: new THREE.Matrix4() }, uLightVP: { value: new THREE.Matrix4() },
        uCam: { value: new THREE.Vector3() }, uSun: { value: SUN_DIR }, uSunCol: { value: new THREE.Color(1.0, 0.62, 0.36).multiplyScalar(15) },
        uAmb: { value: new THREE.Color(0.07, 0.08, 0.12) }, uDensity: { value: 0.0005 }, uFall: { value: 1 / 120 },
        uTime: { value: 0 }, uMax: { value: 3200 }, uStorm: { value: 0 }, uSteps: { value: 40 },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        varying vec2 vUv;
        uniform sampler2D tDepth, tLight;
        uniform mat4 uProjInv, uViewInv, uLightVP;
        uniform vec3 uCam, uSun, uSunCol, uAmb;
        uniform float uDensity, uFall, uTime, uMax, uStorm, uSteps;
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
          float j = ign(gl_FragCoord.xy + mod(uTime * 61.0, 64.0));
          float mu = dot(rd, uSun); const float g = 0.62;
          float phase = (1.0 - g*g) / (12.566 * pow(1.0 + g*g - 2.0*g*mu, 1.5));
          vec3 stormTint = mix(vec3(1.0), vec3(1.4, 0.75, 0.45), uStorm);
          float T = 1.0; vec3 S = vec3(0.0);
          for (int i = 0; i < 64; i++) {
            if (float(i) >= uSteps) break;
            vec3 p = uCam + rd * (float(i) + j) * stepL;
            float dens = uDensity * (1.0 + uStorm * 2.5) * exp(-max(p.y, 0.0) * uFall);
            dens *= 0.45 + 1.1 * n3(p * vec3(0.0035, 0.008, 0.0035) + vec3(uTime * 0.06, 0.0, uTime * 0.04));
            vec4 lp = uLightVP * vec4(p, 1.0);
            vec3 lc = lp.xyz / lp.w * 0.5 + 0.5;
            float lit = 1.0;
            if (lc.x > 0.0 && lc.x < 1.0 && lc.y > 0.0 && lc.y < 1.0 && lc.z < 1.0) lit = step(lc.z - 0.0015, texture2D(tLight, lc.xy).r);
            float a = dens * stepL;
            S += T * a * (uSunCol * lit * phase + uAmb) * stormTint;
            T *= exp(-a);
          }
          gl_FragColor = vec4(S, T);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.volQuad = new FullScreenQuad(this.volMat);

    this.composer = new EffectComposer(r);
    this.compositePass = new ShaderPass({
      uniforms: { tScene: { value: null }, tVol: { value: null }, uVolOn: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D tScene, tVol; uniform float uVolOn;
        void main(){ vec4 s = texture2D(tScene, vUv); vec4 v = texture2D(tVol, vUv);
          vec3 c = uVolOn > 0.5 ? s.rgb * v.a + v.rgb : s.rgb; gl_FragColor = vec4(c, 1.0); }`,
    }, 'none');
    // ShaderPass clones its uniforms (render-target textures can't be cloned), so assign after
    this.compositePass.uniforms.tScene.value = this.sceneRT.texture;
    this.compositePass.uniforms.tVol.value = this.volRT.texture;
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.85, 0.55, 1.15);
    this.gradePass = new ShaderPass({
      uniforms: {
        tDiffuse: { value: null }, uExposure: { value: 1.0 }, uContrast: { value: 1.08 }, uSat: { value: 1.12 },
        uShadow: { value: new THREE.Vector3(-0.35, 0.05, 0.45) }, uHigh: { value: new THREE.Vector3(0.45, 0.15, -0.35) },
        uWB: { value: new THREE.Vector3(1.03, 1.0, 0.95) }, uVignette: { value: 0.42 }, uGrain: { value: 0.035 },
        uTime: { value: 0 }, uStorm: { value: 0 }, uDeath: { value: 0 }, uFlash: { value: 0 },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D tDiffuse;
        uniform float uExposure, uContrast, uSat, uVignette, uGrain, uTime, uStorm, uDeath, uFlash;
        uniform vec3 uShadow, uHigh, uWB;
        vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
        float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main(){
          vec3 c = texture2D(tDiffuse, vUv).rgb * uExposure * uWB;
          c = mix(c, c * vec3(1.35, 0.78, 0.5), uStorm);                 // storm: burnt orange
          c = aces(c);
          vec3 g = pow(c, vec3(1.0 / 2.2));                                // to display space
          g = (g - 0.5) * uContrast + 0.5;
          float l = dot(g, vec3(0.2126, 0.7152, 0.0722));
          g = mix(vec3(l), g, uSat * (1.0 - uDeath * 0.85));
          g += uShadow * 0.07 * (1.0 - smoothstep(0.0, 0.55, l));          // teal shadows
          g += uHigh * 0.06 * smoothstep(0.45, 1.0, l);                    // amber highlights
          g *= mix(1.0, 0.6, uDeath);
          vec2 q = vUv - 0.5; g *= 1.0 - uVignette * dot(q, q) * 2.0;
          g = mix(g, vec3(1.0, 0.75, 0.55), uFlash * 0.35);
          g += (hash(vUv * 1000.0 + fract(uTime) * 100.0) - 0.5) * uGrain;
          gl_FragColor = vec4(clamp(g, 0.0, 1.0), 1.0);
        }`,
    });
    this.fxaaPass = new FXAAPass();
    this.composer.addPass(this.compositePass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.gradePass);
    this.composer.addPass(this.fxaaPass);
  }

  setQuality(q) {
    this.quality = q;
    this.resize();
    const high = q === 'high';
    this.volMat.uniforms.uSteps.value = high ? 40 : 22;
    this.bloomPass.strength = high ? 0.85 : 0.7;
    if (this.reflector) {
      const s = high ? 0.5 : 0.25;
      this.reflector.getRenderTarget().setSize(Math.max(64, innerWidth * s), Math.max(64, innerHeight * s));
    }
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    const pr = Math.min(devicePixelRatio || 1, this.quality === 'high' ? 1.5 : 0.85);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const W = Math.floor(w * pr), H = Math.floor(h * pr);
    this.sceneRT.setSize(W, H);
    const vs = this.quality === 'high' ? 0.5 : 0.35;
    this.volRT.setSize(Math.max(1, Math.floor(W * vs)), Math.max(1, Math.floor(H * vs)));
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
  }

  // ------------------------------------------------------------ shared assets
  makeShared() {
    const t = this.tex;
    for (const k of ['map', 'normalMap', 'roughnessMap']) t.sand[k].repeat.set(1, 1);
    this.mat = {
      rock: triplanar(new THREE.MeshStandardMaterial({ map: t.rock.map, normalMap: t.rock.normalMap, roughnessMap: t.rock.roughnessMap, roughness: 1 }), 1 / 230),
      bone: triplanar(new THREE.MeshStandardMaterial({ color: 0xf0e2c8, map: t.rock.map, normalMap: t.rock.normalMap, roughnessMap: t.rock.roughnessMap, roughness: 0.9 }), 1 / 60),
      pebble: triplanar(new THREE.MeshStandardMaterial({ map: t.rock.map, normalMap: t.rock.normalMap, roughness: 0.95, color: 0xb09080 }), 1 / 30),
      scrub: new THREE.MeshStandardMaterial({ color: 0x5a5a2c, roughness: 0.9, flatShading: true }),
      crystal: new THREE.MeshStandardMaterial({ color: 0x9fe6ee, roughness: 0.05, metalness: 0.1, emissive: 0x2aa8c0, emissiveIntensity: 0.6, envMapIntensity: 2.2 }),
      flesh: new THREE.MeshStandardMaterial({ color: 0x4a2a1e, roughness: 0.45, normalMap: t.rock.normalMap, normalScale: new THREE.Vector2(1.5, 1.5) }),
      fleshInner: new THREE.MeshStandardMaterial({ color: 0x4a2a1e, roughness: 0.45, normalMap: t.rock.normalMap, normalScale: new THREE.Vector2(1.5, 1.5), side: THREE.DoubleSide }),
      mound: new THREE.MeshStandardMaterial({ roughness: 1, color: 0xc0884f }),
      maw: new THREE.MeshBasicMaterial({ vertexColors: true }),
      exhaust: new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 2.4, 0.9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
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
    this.geo = {
      hull: mergeGeometries([hull, fin].map(g => { g.deleteAttribute('uv'); return g; })),
      canopy: new THREE.SphereGeometry(1, 24, 14).scale(0.42, 0.2, 0.26).translate(0.28, 0.36, 0),
      engine: new THREE.CylinderGeometry(0.15, 0.19, 0.62, 16).rotateZ(Math.PI / 2),
      nozzle: new THREE.CircleGeometry(0.14, 16).rotateY(-Math.PI / 2),
      plume: new THREE.ConeGeometry(0.15, 1, 14, 1, true).rotateZ(Math.PI / 2).translate(-0.5, 0, 0),
      shield: new THREE.SphereGeometry(1.45, 24, 16),
      glowPlane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    };
    // box-projected uvs for the hull so the plating texture lands nicely
    const pos = this.geo.hull.attributes.position, uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) { uv[i * 2] = pos.getX(i) * 0.45; uv[i * 2 + 1] = pos.getZ(i) * 0.45 + pos.getY(i) * 0.3; }
    this.geo.hull.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geo.hull.computeVertexNormals();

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
    this.scene.add(this.shardPools);

    // sand burst particles
    this.particleMesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0),
      new THREE.MeshStandardMaterial({ roughness: 0.9 }), 800);
    this.particleMesh.setColorAt(0, new THREE.Color());
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = 0;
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
    const size = world + MARGIN * 2, seg = 320;
    const geo = new THREE.PlaneGeometry(size, size, seg, seg).rotateX(-Math.PI / 2);
    const pos = geo.attributes.position, col = new Float32Array(pos.count * 3), uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + world / 2, z = pos.getZ(i) + world / 2;
      const h = this.heightAt(x, z);
      pos.setXYZ(i, x, h, z);
      uv.setXY(i, x / 90, z / 90);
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
    const t = this.tex.sand;
    const terrain = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap, vertexColors: true,
      normalScale: new THREE.Vector2(0.9, 0.9), roughness: 1, envMapIntensity: 0.4,
    }));
    terrain.receiveShadow = true; terrain.castShadow = true;
    onLayer1(terrain);
    g.add(terrain);

    // glass pans: ONE planar reflector made of every pan's disc (they share a plane)
    const discs = map.pans.map(p => {
      const c = new THREE.CircleGeometry(p.r, 96);
      const edge = new Float32Array(c.attributes.position.count);
      for (let i = 0; i < edge.length; i++) edge[i] = Math.hypot(c.attributes.position.getX(i), c.attributes.position.getY(i)) / p.r;
      c.setAttribute('aEdge', new THREE.BufferAttribute(edge, 1));
      c.translate(p.x, -p.y, 0);
      return c;
    });
    if (discs.length) {
      const s = this.quality === 'high' ? 0.5 : 0.25;
      this.reflector = new Reflector(mergeGeometries(discs), {
        textureWidth: innerWidth * s, textureHeight: innerHeight * s, clipBias: 0.003, multisample: 0,
        shader: {
          name: 'GlassPan',
          uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null },
            tNormal: { value: this.tex.glass }, uTime: { value: 0 } },
          vertexShader: `uniform mat4 textureMatrix; attribute float aEdge;
            varying vec4 vUv; varying vec3 vWorld; varying float vEdge;
            void main(){ vUv = textureMatrix * vec4(position, 1.0); vEdge = aEdge;
              vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
              gl_Position = projectionMatrix * viewMatrix * w; }`,
          fragmentShader: `uniform vec3 color; uniform sampler2D tDiffuse, tNormal; uniform float uTime;
            varying vec4 vUv; varying vec3 vWorld; varying float vEdge;
            void main(){
              vec2 nuv = vWorld.xz / 260.0;
              vec3 n = texture2D(tNormal, nuv + vec2(uTime * 0.004, 0.0)).xyz * 2.0 - 1.0;
              vec3 n2 = texture2D(tNormal, nuv * 2.7 - vec2(0.0, uTime * 0.006)).xyz * 2.0 - 1.0;
              vec2 dist = (n.xy + n2.xy * 0.5) * 0.018;
              vec3 refl = texture2D(tDiffuse, vUv.xy / vUv.w + dist).rgb;
              vec3 V = normalize(cameraPosition - vWorld);
              float fres = 0.32 + 0.68 * pow(1.0 - max(V.y, 0.0), 4.0);   // dark volcanic glass
              vec3 base = vec3(0.006, 0.016, 0.022);
              vec3 c = (base + refl * fres * vec3(0.42, 0.6, 0.68)) * color;
              float rim = smoothstep(0.93, 1.0, vEdge);
              c = mix(c, vec3(1.4, 0.7, 0.35), rim * 0.65);               // hot fused rim (blooms a little)
              c += vec3(0.25, 0.9, 1.1) * smoothstep(0.86, 0.95, vEdge) * (1.0 - rim) * 0.25;
              gl_FragColor = vec4(c, 1.0);
            }`,
        },
      });
      this.reflector.material.uniforms.color.value = new THREE.Color(1, 1, 1);
      this.reflector.material.uniforms.tNormal.value = this.tex.glass;
      this.reflector.rotation.x = -Math.PI / 2;
      this.reflector.position.y = 0.6;
      this.scene.add(this.reflector);
    }

    // ---- procedural instancing --------------------------------------------
    const dummy = new THREE.Object3D();
    const place = (mesh, i, x, y, z, sx, sy, sz, ry, rx = 0, rz = 0) => {
      dummy.position.set(x, y, z); dummy.rotation.set(rx, ry, rz); dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
    };
    const nearPan = (x, z, pad) => map.pans.some(p => Math.hypot(x - p.x, z - p.y) < p.r + pad);
    const nearRock = (x, z, pad) => map.obstacles.some(o => Math.hypot(x - o.x, z - o.y) < o.r + pad);

    // boulders: 3 noise-displaced variants
    const rockVariants = [0, 1, 2].map(v => {
      let ge = new THREE.IcosahedronGeometry(1, 4);
      ge.deleteAttribute('normal'); ge.deleteAttribute('uv');
      ge = mergeVertices(ge);
      const p = ge.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const n = fbm3(x * 1.3 + v * 10, y * 1.3, z * 1.3, 4);
        const k = 0.72 + n * 0.6;
        p.setXYZ(i, x * k, (y < 0 ? y * 0.45 : y) * k, z * k);
      }
      ge.computeVertexNormals();
      return ge;
    });
    const rocks = map.obstacles.filter(o => o.kind === 'rock');
    rockVariants.forEach((ge, v) => {
      const list = rocks.filter((o, i) => i % 3 === v);
      const m = new THREE.InstancedMesh(ge, this.mat.rock, Math.max(1, list.length));
      list.forEach((o, i) => place(m, i, o.x, this.heightAt(o.x, o.y) - o.h * 0.15, o.y, o.r * 1.08, o.h, o.r * 1.08, o.rot));
      m.count = list.length;
      m.castShadow = m.receiveShadow = true;
      g.add(onLayer1(m));
    });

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
      const p = ge.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        const n = fbm3(x * 2.2 + v * 7, y * 5, z * 2.2, 4);
        const strata = Math.sin(y * 34 + n * 3) * 0.035;
        const k = 0.85 + n * 0.35 + strata;
        p.setXYZ(i, x * k, y, z * k);
      }
      ge.computeVertexNormals();
      return ge;
    });
    const spires = map.obstacles.filter(o => o.kind === 'spire');
    spireVariants.forEach((ge, v) => {
      const list = spires.filter((o, i) => i % 2 === v);
      const m = new THREE.InstancedMesh(ge, this.mat.rock, Math.max(1, list.length));
      list.forEach((o, i) => place(m, i, o.x, this.heightAt(o.x, o.y) - 8, o.y, o.r * 1.1, o.h, o.r * 1.1, o.rot));
      m.count = list.length;
      m.castShadow = m.receiveShadow = true;
      g.add(onLayer1(m));
    });

    // fossil rib arches: instanced half-torus ribs plus vertebrae
    const ribList = [], vertList = [];
    for (const a of map.arches) {
      const dir = new THREE.Vector2(Math.cos(a.rot), Math.sin(a.rot));
      for (let i = 0; i < a.ribs; i++) {
        const tt = i / (a.ribs - 1) - 0.5;
        const x = a.x + dir.x * tt * a.len, z = a.y + dir.y * tt * a.len;
        const s = a.span * (1 - tt * tt * 1.4) * 0.5;
        ribList.push({ x, z, s, rot: a.rot, lean: tt * 0.5 });
      }
      for (let i = 0; i < a.ribs * 3; i++) {
        const tt = i / (a.ribs * 3 - 1) - 0.5;
        vertList.push({ x: a.x + dir.x * tt * a.len * 1.15, z: a.y + dir.y * tt * a.len * 1.15, s: 12 * (1 - tt * tt * 1.5) });
      }
    }
    if (ribList.length) {
      const ribGeo = new THREE.TorusGeometry(1, 0.055, 10, 48, Math.PI);
      const m = new THREE.InstancedMesh(ribGeo, this.mat.bone, ribList.length);
      ribList.forEach((r, i) => place(m, i, r.x, this.heightAt(r.x, r.z) - r.s * 0.08, r.z, r.s, r.s * 1.25, r.s, -r.rot + Math.PI / 2, r.lean, 0));
      m.castShadow = m.receiveShadow = true;
      g.add(onLayer1(m));
      const vm = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), this.mat.bone, vertList.length);
      vertList.forEach((v, i) => place(vm, i, v.x, this.heightAt(v.x, v.z) + v.s * 0.2, v.z, v.s, v.s * 0.7, v.s * 1.2, R() * 6));
      vm.castShadow = true;
      g.add(onLayer1(vm));
    }

    // crystal clusters around each pan rim
    const crystals = [];
    for (const p of map.pans) {
      const n = Math.floor(p.r * 0.3);
      for (let i = 0; i < n; i++) {
        const a = R() * Math.PI * 2, d = p.r + 4 + R() * 26;
        crystals.push({ x: p.x + Math.cos(a) * d, z: p.y + Math.sin(a) * d, a, s: 3 + R() * 9 });
      }
    }
    const cm = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1, 0).scale(0.35, 1.6, 0.35), this.mat.crystal, Math.max(1, crystals.length));
    crystals.forEach((c, i) => place(cm, i, c.x, this.heightAt(c.x, c.z), c.z, c.s, c.s, c.s, R() * 6, Math.sin(c.a) * 0.5, -Math.cos(c.a) * 0.5));
    cm.count = crystals.length;
    cm.castShadow = true;
    g.add(cm);

    // thousands of pebbles and scrub, scattered procedurally
    const pebbles = [], scrubs = [];
    const area = world + 600;
    for (let i = 0; i < 4200; i++) {
      const x = R() * area - 300, z = R() * area - 300;
      if (nearPan(x, z, 30) || nearRock(x, z, 6)) continue;
      const cluster = vnoise(x * 0.006, z * 0.006);
      if (R() > cluster * 1.4) continue;
      pebbles.push({ x, z, s: 1.5 + R() * R() * 7 });
    }
    for (let i = 0; i < 900; i++) {
      const x = R() * area - 300, z = R() * area - 300;
      if (nearPan(x, z, 60) || nearRock(x, z, 20)) continue;
      scrubs.push({ x, z, s: 6 + R() * 10 });
    }
    // pebbles use a low-poly rock (80 triangles) since there are thousands of them
    const pebbleGeo = new THREE.IcosahedronGeometry(1, 1);
    { const p = pebbleGeo.attributes.position;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 0.75 + fbm3(x * 2, y * 2, z * 2, 2) * 0.5; p.setXYZ(i, x * k, y * k, z * k); }
      pebbleGeo.computeVertexNormals(); }
    const pm = new THREE.InstancedMesh(pebbleGeo, this.mat.pebble, Math.max(1, pebbles.length));
    pebbles.forEach((p, i) => place(pm, i, p.x, this.heightAt(p.x, p.z) - p.s * 0.2, p.z, p.s, p.s * 0.6, p.s, R() * 6));
    pm.count = pebbles.length;
    pm.receiveShadow = true;
    g.add(pm);
    const twig = new THREE.ConeGeometry(0.08, 1, 4).translate(0, 0.5, 0);
    const parts = [];
    for (let k = 0; k < 7; k++) {
      const c = twig.clone();
      c.rotateZ(0.35 + (k % 3) * 0.2); c.rotateY(k * 0.9); c.scale(1, 0.7 + (k % 2) * 0.5, 1);
      parts.push(c);
    }
    const sm2 = new THREE.InstancedMesh(mergeGeometries(parts), this.mat.scrub, Math.max(1, scrubs.length));
    scrubs.forEach((s, i) => place(sm2, i, s.x, this.heightAt(s.x, s.z) - 1, s.z, s.s, s.s, s.s, R() * 6));
    sm2.count = scrubs.length;
    sm2.castShadow = true;
    g.add(sm2);

    this.setQuality(this.quality);
  }

  // ------------------------------------------------------------ skimmers
  makeSkimmer(color) {
    const grp = new THREE.Group();
    const hullMat = new THREE.MeshPhysicalMaterial({
      color, map: this.tex.hull.map, normalMap: this.tex.hull.normalMap, roughnessMap: this.tex.hull.roughnessMap,
      metalnessMap: this.tex.hull.metalnessMap, metalness: 1, roughness: 1, clearcoat: 0.6, clearcoatRoughness: 0.25,
    });
    const hull = new THREE.Mesh(this.geo.hull, hullMat);
    const canopy = new THREE.Mesh(this.geo.canopy, this.mat.canopy);
    const engMat = new THREE.MeshStandardMaterial({ color: 0x2a2a30, metalness: 0.9, roughness: 0.35 });
    const glowCol = new THREE.Color(color).lerp(new THREE.Color(1, 0.7, 0.4), 0.5);
    const nozzleMat = new THREE.MeshBasicMaterial({ color: glowCol.clone().multiplyScalar(3) });
    grp.add(hull, canopy);
    const plumes = [];
    for (const side of [-1, 1]) {
      const e = new THREE.Mesh(this.geo.engine, engMat); e.position.set(-0.45, 0.24, side * 0.5);
      const n = new THREE.Mesh(this.geo.nozzle, nozzleMat); n.position.set(-0.77, 0.24, side * 0.5);
      const p = new THREE.Mesh(this.geo.plume, this.mat.exhaust); p.position.set(-0.76, 0.24, side * 0.5);
      grp.add(e, n, p); plumes.push(p);
    }
    grp.traverse(o => { if (o.isMesh && o.material !== this.mat.exhaust) { o.castShadow = true; o.receiveShadow = true; o.layers.enable(1); } });
    const shield = new THREE.Mesh(this.geo.shield, this.mat.shield);
    grp.add(shield);
    const under = new THREE.Mesh(this.geo.glowPlane, new THREE.MeshBasicMaterial({
      map: this.tex.glow, color: new THREE.Color(color).multiplyScalar(0.9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.scene.add(grp, under);
    return { grp, hullMat, nozzleMat, glowCol, plumes, shield, under, x: 0, z: 0, a: 0, s: 0, bank: 0, init: false };
  }

  // ------------------------------------------------------------ effects
  burst(x, z, color, n = 40, power = 1) {
    const base = new THREE.Color(color);
    const y = this.heightAt(x, z);
    for (let i = 0; i < n && this.particles.length < 800; i++) {
      const a = Math.random() * Math.PI * 2, sp = (120 + Math.random() * 260) * power;
      this.particles.push({
        x, y: y + 5, z, vx: Math.cos(a) * sp, vy: (200 + Math.random() * 380) * power, vz: Math.sin(a) * sp,
        life: 1.2 + Math.random() * 0.8, s: 2 + Math.random() * 5, c: base.clone().offsetHSL(0, 0, (Math.random() - 0.5) * 0.2),
      });
    }
  }
  shake(amount) { this.shakeAmt = Math.max(this.shakeAmt, amount); }
  flashOnce(amount) { this.flash = Math.max(this.flash, amount); }

  // ------------------------------------------------------------ per frame
  render(dt, ctx) {
    this.time += dt;
    const { state, myId, roster } = ctx;
    if (!this.map) { this.renderIdle(dt); return; }
    const T = this.time;
    const k = 1 - Math.exp(-dt * 12);
    const dummy = this.dummy || (this.dummy = new THREE.Object3D());
    const radiusFor = s => 16 + Math.sqrt(Math.max(0, s)) * 2.3;

    // ---- skimmers
    const seen = new Set();
    let me = null;
    if (state) for (const p of state.players) {
      const [id, x, y, ang, shards, alive, prot, boost] = p;
      seen.add(id);
      const info = roster.get(id) || { color: '#ffffff', name: '' };
      let s = this.players.get(id);
      if (!s) { s = this.makeSkimmer(info.color); this.players.set(id, s); }
      if (!s.init || Math.hypot(s.x - x, s.z - y) > 400) { s.x = x; s.z = y; s.a = ang; s.s = shards; s.init = true; }
      s.x += (x - s.x) * k; s.z += (y - s.z) * k; s.s += (shards - s.s) * k;
      let da = ang - s.a; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
      s.a += da * k;
      s.bank += (Math.max(-0.5, Math.min(0.5, da * 3)) - s.bank) * k;
      const R = radiusFor(s.s);
      s.grp.visible = s.under.visible = !!alive;
      if (id === myId) me = { x: s.x, z: s.z, R, alive: !!alive };
      if (!alive) continue;
      const gh = this.heightAt(s.x, s.z);
      const hx = this.heightAt(s.x + 12, s.z) - this.heightAt(s.x - 12, s.z);
      const hz = this.heightAt(s.x, s.z + 12) - this.heightAt(s.x, s.z - 12);
      const onGlass = this.map.pans.some(pn => Math.hypot(s.x - pn.x, s.z - pn.y) < pn.r);
      const hover = (onGlass ? 0.6 : gh) + R * 0.22 + Math.sin(T * 3 + id) * R * 0.04;
      s.grp.position.set(s.x, Math.max(hover, onGlass ? 0.6 + R * 0.22 : hover), s.z);
      s.grp.rotation.set(0, 0, 0);
      s.grp.rotateY(-s.a);
      // pitch with the slope ahead, roll into turns
      const fx = Math.cos(s.a), fz = Math.sin(s.a);
      s.grp.rotateZ(Math.atan2(-(hx * fx + hz * fz), 24) * (onGlass ? 0 : 0.8));
      s.grp.rotateX(s.bank);
      s.grp.scale.setScalar(R);
      const boosting = !!boost;
      s.nozzleMat.color.copy(s.glowCol).multiplyScalar(boosting ? 9 : 2.5 + Math.sin(T * 20 + id) * 0.3);
      for (const pl of s.plumes) { pl.visible = boosting; pl.scale.set(1.2 + Math.random() * 0.9, 1, 1); }
      s.shield.visible = !!prot;
      if (prot) this.mat.shield.opacity = 0.12 + 0.08 * Math.sin(T * 10);
      s.under.position.set(s.x, (onGlass ? 0.7 : gh) + 1.2, s.z);
      s.under.scale.setScalar(R * (boosting ? 4.2 : 3.2));
    }
    for (const [id, s] of this.players) if (!seen.has(id)) {
      this.scene.remove(s.grp, s.under); s.hullMat.dispose(); s.nozzleMat.dispose(); s.under.material.dispose();
      this.players.delete(id);
    }

    // ---- shards
    let n = 0;
    if (state) {
      const sh = state.shards, cyan = new THREE.Color(0.3, 1.7, 2.4), pink = new THREE.Color(2.6, 0.5, 1.9), gold = new THREE.Color(2.6, 1.6, 0.4);
      for (let i = 0; i < sh.length && n < 2000; i += 3) {
        const x = sh[i], z = sh[i + 1], v = sh[i + 2];
        const sz = v >= 5 ? 9 : v >= 2 ? 7 : 5;
        const ph = (x * 0.037 + z * 0.051) % 6.28;
        const onGlass = this.map.pans.some(pn => (x - pn.x) ** 2 + (z - pn.y) ** 2 < pn.r * pn.r);
        const gy = onGlass ? 0.6 : this.cachedHeight(x, z);
        dummy.position.set(x, gy + sz * 1.6 + Math.sin(T * 2.2 + ph) * 2.5, z);
        dummy.rotation.set(0, T * 1.5 + ph, 0.25);
        dummy.scale.setScalar(sz);
        dummy.updateMatrix();
        this.shards.setMatrixAt(n, dummy.matrix);
        const c = v >= 5 ? pink : v >= 2 ? gold : cyan;
        this.shards.setColorAt(n, c);
        dummy.position.set(x, gy + 1.5, z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(sz * 7);
        dummy.updateMatrix();
        this.shardPools.setMatrixAt(n, dummy.matrix);
        this.shardPools.setColorAt(n, c.clone().multiplyScalar(0.22));
        n++;
      }
    }
    this.shards.count = this.shardPools.count = n;
    this.shards.instanceMatrix.needsUpdate = this.shardPools.instanceMatrix.needsUpdate = true;
    if (this.shards.instanceColor) this.shards.instanceColor.needsUpdate = true;
    if (this.shardPools.instanceColor) this.shardPools.instanceColor.needsUpdate = true;

    // ---- burrowers
    this.updateBurrowers(state, dt);

    // ---- particles
    let pc = 0;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      p.vy -= 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const gy = this.heightAt(p.x, p.z);
      if (p.y < gy) { p.y = gy; p.vy *= -0.25; p.vx *= 0.6; p.vz *= 0.6; }
      if (p.life <= 0) { this.particles.splice(i, 1); continue; }
    }
    for (const p of this.particles) {
      dummy.position.set(p.x, p.y, p.z); dummy.rotation.set(p.x, p.z, 0);
      dummy.scale.setScalar(p.s * Math.min(1, p.life * 2)); dummy.updateMatrix();
      this.particleMesh.setMatrixAt(pc, dummy.matrix); this.particleMesh.setColorAt(pc, p.c); pc++;
    }
    this.particleMesh.count = pc;
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;

    // ---- storm wall
    const stormStart = this.W * 0.72;
    const storming = state && state.phase === 'playing' && state.storm < stormStart - 1;
    this.storm.visible = !!storming;
    if (storming) {
      this.storm.scale.set(state.storm, 520, state.storm);
      this.storm.position.set(this.W / 2, -40, this.W / 2);
      this.storm.material.uniforms.uTime.value = T;
    }

    // ---- camera
    if (me) this.camTarget.lerp(new THREE.Vector3(me.x, this.heightAt(me.x, me.z), me.z), 1 - Math.exp(-dt * 9));
    const zoom = me ? Math.min(1.7, 1 + (me.R - 16) / 90) : 1.2;
    const cam = this.camera;
    cam.position.copy(this.camTarget).addScaledVector(CAM_OFFSET, zoom);
    this.shakeAmt *= Math.exp(-dt * 5);
    cam.position.x += (Math.random() - 0.5) * this.shakeAmt;
    cam.position.y += (Math.random() - 0.5) * this.shakeAmt;
    cam.lookAt(this.camTarget);
    cam.updateMatrixWorld();
    this.sky.position.copy(cam.position);

    // ---- lights follow the action
    const focus = this.camTarget.clone().add(new THREE.Vector3(0, 0, -150));
    this.sun.position.copy(focus).addScaledVector(SUN_DIR, 2500);
    this.sun.target.position.copy(focus);
    this.sun.target.updateMatrixWorld();
    this.lightCam.position.copy(focus).addScaledVector(SUN_DIR, 3000);
    this.lightCam.lookAt(focus);
    this.lightCam.updateMatrixWorld();
    this.lightCam.updateProjectionMatrix();
    if (this.reflector) this.reflector.material.uniforms.uTime.value = T;

    // ---- labels
    this.updateLabels(state, roster, myId);

    // ---- grading reacts to the game
    const gu = this.gradePass.uniforms;
    const meOutside = me && storming && Math.hypot(me.x - this.W / 2, me.z - this.W / 2) > state.storm;
    gu.uStorm.value += ((meOutside ? 0.85 : storming ? 0.3 : 0) - gu.uStorm.value) * k * 0.5;
    gu.uDeath.value += ((me && !me.alive && state.phase === 'playing' ? 1 : 0) - gu.uDeath.value) * k * 0.6;
    this.flash *= Math.exp(-dt * 4);
    gu.uFlash.value = this.flash;
    gu.uTime.value = T;
    this.volMat.uniforms.uStorm.value = gu.uStorm.value;
    this.renderFrame(dt);
  }

  updateBurrowers(state, dt) {
    const T = this.time, dummy = this.dummy;
    const list = state ? state.burrowers : [];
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

  updateLabels(state, roster, myId) {
    const seen = new Set();
    if (state) for (const p of state.players) {
      const id = p[0], s = this.players.get(id);
      if (!s || !p[5]) continue;
      seen.add(id);
      let el = this.labels.get(id);
      if (!el) { el = document.createElement('div'); el.className = 'label'; this.labelsEl.appendChild(el); this.labels.set(id, el); }
      const info = roster.get(id) || { name: '?' };
      const txt = `${info.name} · ${p[4]}`;
      if (el.textContent !== txt) el.textContent = txt;
      el.classList.toggle('mine', id === myId);
      const R = s.grp.scale.x;
      const v = new THREE.Vector3(s.x, s.grp.position.y + R * 1.3, s.z).project(this.camera);
      if (v.z > 1) { el.style.display = 'none'; continue; }
      el.style.display = '';
      el.style.transform = `translate(-50%, -100%) translate(${(v.x * 0.5 + 0.5) * innerWidth}px, ${(-v.y * 0.5 + 0.5) * innerHeight}px)`;
    }
    for (const [id, el] of this.labels) if (!seen.has(id)) { el.remove(); this.labels.delete(id); }
  }

  renderFrame(dt) {
    const r = this.renderer;
    // 1. sun depth for volumetrics
    if (this.volMat.uniforms.uSteps.value > 0) {
      this.scene.overrideMaterial = this.depthOnly;
      const bg = this.scene.background; this.scene.background = null;
      r.setRenderTarget(this.lightRT);
      r.clear();
      r.render(this.scene, this.lightCam);
      this.scene.overrideMaterial = null;
      this.scene.background = bg;
    }
    // 2. main scene (the reflector renders its mirror pass during this)
    r.shadowMap.needsUpdate = true;
    r.setRenderTarget(this.sceneRT);
    r.clear();
    r.render(this.scene, this.camera);
    // 3. volumetric light, half resolution
    const u = this.volMat.uniforms;
    u.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    u.uViewInv.value.copy(this.camera.matrixWorld);
    u.uLightVP.value.multiplyMatrices(this.lightCam.projectionMatrix, this.lightCam.matrixWorldInverse);
    u.uCam.value.copy(this.camera.position);
    u.uTime.value = this.time;
    r.setRenderTarget(this.volRT);
    this.volQuad.render(r);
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
  screenToGround(mx, my) {
    const ndc = new THREE.Vector2(mx / innerWidth * 2 - 1, -(my / innerHeight) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.camTarget.y);
    const hit = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    return { x: hit.x, y: hit.z };
  }
}
