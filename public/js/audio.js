// Tiny synthesized sound effects (WebAudio, no files).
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

function tone(freq, dur, { type = 'sine', gain = 0.2, slide = 0, delay = 0 } = {}) {
  const c = ensure(); if (!c || volume <= 0) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator(), g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}

let noiseBuf = null;
function noise(dur, { gain = 0.25, freq = 800, q = 0.8, slide = 1, delay = 0 } = {}) {
  const c = ensure(); if (!c || volume <= 0) return;
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate, c.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = c.currentTime + delay;
  const s = c.createBufferSource(); s.buffer = noiseBuf;
  const f = c.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = q;
  f.frequency.setValueAtTime(freq, t);
  if (slide !== 1) f.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(master);
  s.start(t); s.stop(t + dur + 0.05);
}

let lastPickup = 0;
export const sfx = {
  pickup(big) {
    const now = performance.now();
    if (now - lastPickup < 45) return;
    lastPickup = now;
    tone(big ? 1320 : 880 + Math.random() * 160, 0.12, { type: 'triangle', gain: big ? 0.12 : 0.06, slide: 1.4 });
  },
  dash() { noise(0.28, { gain: 0.3, freq: 600, slide: 4, q: 1.2 }); tone(220, 0.2, { type: 'sawtooth', gain: 0.05, slide: 2.5 }); },
  pulse() { tone(140, 0.45, { type: 'sine', gain: 0.35, slide: 0.4 }); noise(0.5, { gain: 0.25, freq: 300, slide: 0.3, q: 0.6 }); },
  hit() { noise(0.2, { gain: 0.2, freq: 1200, q: 2 }); },
  bank(n) {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, { type: 'triangle', gain: 0.09, delay: i * 0.06 }));
    if (n > 60) tone(1568, 0.4, { type: 'sine', gain: 0.06, delay: 0.26 });
  },
  eat() { tone(300, 0.25, { type: 'square', gain: 0.08, slide: 0.5 }); noise(0.3, { gain: 0.2, freq: 500 }); },
  die() { tone(220, 0.7, { type: 'sawtooth', gain: 0.12, slide: 0.25 }); noise(0.8, { gain: 0.25, freq: 250, slide: 0.4 }); },
  rumble(power = 1) { noise(1.2, { gain: 0.35 * power, freq: 90, q: 0.5 }); tone(48, 1.0, { gain: 0.25 * power, slide: 0.7 }); },
  perk() { [660, 880, 1100].forEach((f, i) => tone(f, 0.16, { type: 'sine', gain: 0.08, delay: i * 0.05 })); },
  event() { tone(392, 0.35, { type: 'triangle', gain: 0.1 }); tone(587, 0.5, { type: 'triangle', gain: 0.1, delay: 0.15 }); },
  meteor() { noise(0.6, { gain: 0.3, freq: 400, slide: 0.2, q: 0.7 }); tone(70, 0.5, { gain: 0.25, slide: 0.5 }); },
  click() { tone(660, 0.06, { type: 'triangle', gain: 0.05 }); },
};
