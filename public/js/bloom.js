// Dual-filter (Kawase) bloom: a chain of half-size downsamples with a soft-knee threshold,
// then tent-filtered upsamples added back up the chain. Wider and smoother than a
// separable gaussian and cheaper per pixel. Optional procedural lens dirt on top.
import * as THREE from 'three';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

export class DualBloomPass extends Pass {
  constructor({ strength = 0.8, threshold = 1.0, knee = 0.6, levels = 6, dirt = null, dirtAmount = 0 } = {}) {
    super();
    this.strength = strength; this.threshold = threshold; this.knee = knee;
    this.levels = levels; this.maxLevels = 7;
    this.mips = [];
    for (let i = 0; i < this.maxLevels; i++) {
      this.mips.push(new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter }));
    }
    // 1. prefilter + first downsample: 5-tap box blend with a soft-knee threshold
    this.prefilter = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: threshold }, uKnee: { value: knee } },
      vertexShader: VERT,
      fragmentShader: `varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold, uKnee;
        vec3 knee(vec3 c) {
          float br = max(c.r, max(c.g, c.b));
          float soft = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
          soft = soft * soft / (4.0 * uKnee + 1e-4);
          return c * max(soft, br - uThreshold) / max(br, 1e-4);
        }
        void main(){
          vec2 t = uTexel;
          vec3 a = texture2D(tSrc, vUv + t * vec2(-1.0, -1.0)).rgb, b = texture2D(tSrc, vUv + t * vec2(1.0, -1.0)).rgb;
          vec3 c = texture2D(tSrc, vUv + t * vec2(-1.0, 1.0)).rgb, d = texture2D(tSrc, vUv + t * vec2(1.0, 1.0)).rgb;
          vec3 e = texture2D(tSrc, vUv).rgb;
          // weighted so single bright pixels don't flicker (karis-style average of the groups)
          vec3 col = e * 0.5 + (a + b + c + d) * 0.125;
          // Compress extreme emitters before spreading light. A shared scale
          // keeps the hue of team strips and leaves the direct image untouched.
          float peak = max(col.r, max(col.g, col.b));
          float excess = max(peak - 1.5, 0.0);
          col *= (peak - excess + excess / (1.0 + excess * 0.55)) / max(peak, 1e-4);
          gl_FragColor = vec4(knee(col), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    // 2. downsample: centre + 4 diagonal taps
    this.down = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } },
      vertexShader: VERT,
      fragmentShader: `varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel;
        void main(){
          vec2 h = uTexel;
          vec3 s = texture2D(tSrc, vUv).rgb * 4.0;
          s += texture2D(tSrc, vUv - h).rgb + texture2D(tSrc, vUv + h).rgb;
          s += texture2D(tSrc, vUv + vec2(h.x, -h.y)).rgb + texture2D(tSrc, vUv - vec2(h.x, -h.y)).rgb;
          gl_FragColor = vec4(s / 8.0, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    // 3. upsample: 8-tap tent, additively blended onto the next larger level
    this.up = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uScatter: { value: 0.85 } },
      vertexShader: VERT,
      fragmentShader: `varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uScatter;
        void main(){
          vec2 h = uTexel;
          vec3 s = texture2D(tSrc, vUv + vec2(-h.x * 2.0, 0.0)).rgb + texture2D(tSrc, vUv + vec2(h.x * 2.0, 0.0)).rgb;
          s += texture2D(tSrc, vUv + vec2(0.0, -h.y * 2.0)).rgb + texture2D(tSrc, vUv + vec2(0.0, h.y * 2.0)).rgb;
          s += (texture2D(tSrc, vUv + vec2(-h.x, h.y)).rgb + texture2D(tSrc, vUv + vec2(h.x, h.y)).rgb +
                texture2D(tSrc, vUv + vec2(-h.x, -h.y)).rgb + texture2D(tSrc, vUv + vec2(h.x, -h.y)).rgb) * 2.0;
          gl_FragColor = vec4(s / 12.0 * uScatter, 1.0);
        }`,
      blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false, transparent: true,
    });
    // 4. composite onto the scene, lens dirt lifts the bloom where the "glass" is smudged
    this.combine = new THREE.ShaderMaterial({
      uniforms: { tScene: { value: null }, tBloom: { value: null }, tDirt: { value: dirt }, uStrength: { value: strength },
        uDirt: { value: dirtAmount }, uAspect: { value: 1 } },
      vertexShader: VERT,
      fragmentShader: `varying vec2 vUv; uniform sampler2D tScene, tBloom, tDirt; uniform float uStrength, uDirt, uAspect;
        void main(){
          vec3 s = texture2D(tScene, vUv).rgb;
          vec3 b = texture2D(tBloom, vUv).rgb;
          float d = uDirt > 0.0 ? texture2D(tDirt, vec2((vUv.x - 0.5) * uAspect * 0.6 + 0.5, vUv.y)).r : 0.0;
          gl_FragColor = vec4(s + b * uStrength * (1.0 + d * uDirt), 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.quad = new FullScreenQuad(null);
    this.w = 1; this.h = 1;
  }

  setSize(w, h) {
    this.w = w; this.h = h;
    let mw = Math.max(1, w >> 1), mh = Math.max(1, h >> 1);
    for (const m of this.mips) { m.setSize(mw, mh); mw = Math.max(1, mw >> 1); mh = Math.max(1, mh >> 1); }
    this.combine.uniforms.uAspect.value = w / Math.max(1, h);
  }

  render(renderer, writeBuffer, readBuffer) {
    const L = Math.max(2, Math.min(this.maxLevels, this.levels));
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    // prefilter into mip 0 (half res)
    this.prefilter.uniforms.tSrc.value = readBuffer.texture;
    this.prefilter.uniforms.uTexel.value.set(1 / readBuffer.width, 1 / readBuffer.height);
    this.prefilter.uniforms.uThreshold.value = this.threshold;
    this.prefilter.uniforms.uKnee.value = this.knee;
    this.draw(renderer, this.prefilter, this.mips[0], true);
    for (let i = 1; i < L; i++) {
      const src = this.mips[i - 1];
      this.down.uniforms.tSrc.value = src.texture;
      this.down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      this.draw(renderer, this.down, this.mips[i], true);
    }
    for (let i = L - 1; i > 0; i--) {
      const src = this.mips[i];
      this.up.uniforms.tSrc.value = src.texture;
      this.up.uniforms.uTexel.value.set(0.5 / src.width, 0.5 / src.height);
      this.draw(renderer, this.up, this.mips[i - 1], false);
    }
    const cu = this.combine.uniforms;
    cu.tScene.value = readBuffer.texture; cu.tBloom.value = this.mips[0].texture; cu.uStrength.value = this.strength;
    this.draw(renderer, this.combine, this.renderToScreen ? null : writeBuffer, true);
    renderer.autoClear = prevAuto;
  }

  draw(renderer, mat, target, clear) {
    renderer.setRenderTarget(target);
    if (clear) renderer.clear();
    this.quad.material = mat;
    this.quad.render(renderer);
  }

  dispose() {
    for (const m of this.mips) m.dispose();
    for (const m of [this.prefilter, this.down, this.up, this.combine]) m.dispose();
    this.quad.dispose();
  }
}
