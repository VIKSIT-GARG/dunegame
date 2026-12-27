// Tiny synthesized sound effects for The Hunger (WebAudio, no files).
let ctx = null, master = null, volume = 0.5;

function ensure() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export function setVolume(v) { volume = v; if (master) master.gain.value = v; }
export function unlock() { ensure(); }

function out(c, pan) {
  if (!pan || !c.createStereoPanner) return master;
  const p = c.createStereoPanner(); p.pan.value = Math.max(-1, Math.min(1, pan)); p.connect(master); return p;
}

function tone(freq, dur, { type = 'sine', gain = 0.2, slide = 0, delay = 0, pan = 0, attack = 0.01 } = {}) {
  const c = ensure(); if (!c || volume <= 0) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(out(c, pan));
  o.start(t); o.stop(t + dur + 0.02);
}

let noiseBuf = null;
function noise(dur, { gain = 0.25, freq = 800, q = 0.8, slide = 1, delay = 0, pan = 0, attack = 0.02, type = 'bandpass' } = {}) {
  const c = ensure(); if (!c || volume <= 0) return;
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = c.currentTime + delay;
  const s = c.createBufferSource(); s.buffer = noiseBuf;
  const f = c.createBiquadFilter(); f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(freq, t);
  if (slide !== 1) f.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(out(c, pan));
  s.start(t); s.stop(t + dur + 0.05);
}

let lastPickup = 0, lastPing = 0, lastLow = 0;
export const sfx = {
  pickup(big) {
    const now = performance.now();
    if (now - lastPickup < 45) return;
    lastPickup = now;
    tone(big ? 1320 : 880 + Math.random() * 160, 0.12, { type: 'triangle', gain: big ? 0.12 : 0.06, slide: 1.4 });
    if (big) tone(1760, 0.18, { type: 'sine', gain: 0.05, delay: 0.06 });
  },
  dash() { noise(0.28, { gain: 0.3, freq: 600, slide: 4, q: 1.2 }); tone(220, 0.2, { type: 'sawtooth', gain: 0.05, slide: 2.5 }); },
  hit() { noise(0.2, { gain: 0.2, freq: 1200, q: 2 }); },
  eat() { tone(300, 0.25, { type: 'square', gain: 0.08, slide: 0.5 }); noise(0.3, { gain: 0.2, freq: 500 }); },
  rumble(power = 1) { noise(1.2, { gain: 0.35 * power, freq: 90, q: 0.5 }); tone(48, 1.0, { gain: 0.25 * power, slide: 0.7 }); },
  click() { tone(660, 0.06, { type: 'triangle', gain: 0.05 }); },
  // a crack opening: low rumble with dry crackles on top
  warn(power = 1, pan = 0) {
    noise(0.7, { gain: 0.3 * power, freq: 70, q: 0.6, pan, attack: 0.15 });
    tone(41, 0.7, { gain: 0.22 * power, slide: 1.25, pan, attack: 0.2 });
    for (let i = 0; i < 6; i++) noise(0.04, { gain: 0.12 * power, freq: 2200 + Math.random() * 2400, q: 3, delay: 0.08 + Math.random() * 0.5, pan });
  },
  // the sand bursts open
  erupt(power = 1, pan = 0) {
    tone(70, 0.9, { type: 'sine', gain: 0.45 * power, slide: 0.35, pan });
    tone(140, 0.35, { type: 'square', gain: 0.05 * power, slide: 0.3, pan });
    noise(1.1, { gain: 0.42 * power, freq: 380, slide: 0.18, q: 0.5, pan, attack: 0.005 });
    noise(0.4, { gain: 0.2 * power, freq: 2600, slide: 0.4, q: 0.7, pan, attack: 0.005 });
  },
  // you got swallowed: a falling groan and a gulp, then the world goes deep
  eaten() {
    tone(330, 1.1, { type: 'sawtooth', gain: 0.1, slide: 0.18 });
    tone(165, 1.3, { type: 'triangle', gain: 0.16, slide: 0.25, delay: 0.05 });
    noise(0.9, { gain: 0.3, freq: 600, slide: 0.12, q: 0.6 });
    tone(55, 1.6, { gain: 0.3, slide: 0.6, delay: 0.5, attack: 0.3 });
  },
  // you ate someone (as a burrower)
  feast() {
    tone(90, 0.45, { gain: 0.35, slide: 0.6 });
    noise(0.35, { gain: 0.22, freq: 300, slide: 0.5 });
    [392, 523].forEach((f, i) => tone(f, 0.3, { type: 'triangle', gain: 0.06, delay: 0.15 + i * 0.08 }));
  },
  // a flare: rising whoosh with a sparkle tail
  flare(power = 1, pan = 0) {
    noise(0.55, { gain: 0.32 * power, freq: 500, slide: 6, q: 0.9, pan, attack: 0.08 });
    for (let i = 0; i < 7; i++) tone(2200 + Math.random() * 2200, 0.09, { type: 'sine', gain: 0.04 * power, delay: 0.3 + i * 0.05 + Math.random() * 0.03, pan });
  },
  // a thumper: heavy low thud
  thump(power = 1, pan = 0) {
    tone(62, 0.32, { gain: 0.4 * power, slide: 0.45, pan, attack: 0.003 });
    noise(0.16, { gain: 0.18 * power, freq: 160, q: 0.8, pan, attack: 0.003 });
  },
  // burrower sonar: a soft ping, panned toward the ripple, at most every 0.4 s
  ping(strength = 1, pan = 0) {
    const now = performance.now();
    if (now - lastPing < 400) return;
    lastPing = now;
    const f = 520 + strength * 380;
    tone(f, 0.55, { type: 'sine', gain: 0.05 + 0.08 * strength, slide: 0.92, pan });
    tone(f * 1.5, 0.3, { type: 'sine', gain: 0.02 + 0.03 * strength, delay: 0.02, pan });
  },
  // the last minute: an ominous swell
  lastLight() {
    [55, 82.4, 110, 116.5].forEach((f, i) => tone(f, 3.2, { type: i % 2 ? 'sawtooth' : 'triangle', gain: i % 2 ? 0.035 : 0.12, attack: 1.6, delay: i * 0.05 }));
    noise(3.2, { gain: 0.14, freq: 160, slide: 2.4, q: 0.5, attack: 1.8 });
  },
  blind() { noise(1.2, { gain: 0.25, freq: 4000, slide: 0.2, q: 0.4, attack: 0.005 }); tone(3000, 1.2, { gain: 0.04, slide: 0.5 }); },
  lowFuel() {
    const now = performance.now();
    if (now - lastLow < 2500) return;
    lastLow = now;
    tone(740, 0.09, { type: 'square', gain: 0.035 }); tone(740, 0.09, { type: 'square', gain: 0.035, delay: 0.14 });
  },
  tick(last) { tone(last ? 880 : 520, last ? 0.4 : 0.08, { type: 'triangle', gain: last ? 0.12 : 0.06 }); },
  hungerRise() { tone(49, 2.0, { type: 'sawtooth', gain: 0.07, slide: 1.5, attack: 0.6 }); tone(98, 2.0, { gain: 0.12, slide: 1.4, attack: 0.6 }); },
  win() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.5, { type: 'triangle', gain: 0.1, delay: i * 0.11 })); tone(1568, 0.9, { gain: 0.06, delay: 0.46 }); },
  lose() { [392, 330, 262, 196].forEach((f, i) => tone(f, 0.6, { type: 'triangle', gain: 0.09, delay: i * 0.16 })); tone(65, 1.6, { gain: 0.2, slide: 0.8, delay: 0.5 }); },
  feed() { [262, 311, 392].forEach((f, i) => tone(f, 0.7, { type: 'sawtooth', gain: 0.04, delay: i * 0.12 })); tone(49, 1.8, { gain: 0.25, slide: 0.9, delay: 0.1 }); },
};
