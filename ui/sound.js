// Every sound is synthesised, so there are no audio files.

let ctx = null;
let master = null;
let noiseBuffer = null;
let muted = false;
try {
  muted = localStorage.getItem('barva.muted') === '1';
} catch {
  // Storage can be unavailable; sound just starts on.
}

function ready() {
  if (muted) return false;
  if (!ctx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return false;
    ctx = new Ctor();
    master = ctx.createGain();
    master.gain.value = 0.55;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp).connect(ctx.destination);
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuffer.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
  return true;
}

function noise({ at = 0, dur, type = 'bandpass', freq, to, q = 0.8, gain }) {
  const t = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.setValueAtTime(freq, t);
  if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur);
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.012, dur / 3));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.5, dur + 0.02);
}

function tone({ at = 0, freq, to, dur, gain, type = 'sine' }) {
  const t = ctx.currentTime + at;
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

// A plucked-string note, something like a bandura.
function pluck(freq, at, gain = 0.2) {
  tone({ at, freq, dur: 0.7, gain, type: 'triangle' });
  tone({ at, freq: freq * 2.003, dur: 0.35, gain: gain * 0.35 });
  tone({ at, freq: freq * 3.01, dur: 0.18, gain: gain * 0.18 });
}

const EFFECTS = {
  slide: () => noise({ dur: 0.16, freq: 2400, to: 900, q: 0.7, gain: 0.18 }),
  place: () => {
    noise({ dur: 0.07, type: 'lowpass', freq: 3200, gain: 0.42 });
    tone({ freq: 170, to: 70, dur: 0.09, gain: 0.3 });
  },
  shuffle: () => {
    for (let i = 0; i < 16; i++) noise({ at: i * 0.028 + Math.random() * 0.01, dur: 0.04, freq: 1800 + Math.random() * 1600, q: 1.2, gain: 0.13 });
  },
  hover: () => noise({ dur: 0.04, freq: 3800, q: 1.5, gain: 0.04 }),
  deny: () => tone({ freq: 190, to: 130, dur: 0.16, gain: 0.18, type: 'triangle' }),
  turn: () => {
    pluck(587.33, 0, 0.11);
    pluck(880, 0.09, 0.09);
  },
  penalty: () => {
    pluck(311.13, 0, 0.18);
    pluck(233.08, 0.12, 0.18);
  },
  skip: () => {
    pluck(392, 0, 0.14);
    pluck(277.18, 0.08, 0.14);
  },
  reverse: () => [440, 554.37, 440].forEach((f, i) => pluck(f, i * 0.07, 0.12)),
  call: () => [659.25, 830.61, 987.77].forEach((f, i) => pluck(f, i * 0.08, 0.2)),
  win: () => [392, 493.88, 587.33, 783.99, 987.77, 1174.66].forEach((f, i) => pluck(f, i * 0.11, 0.2)),
  lose: () => [392, 369.99, 293.66, 246.94].forEach((f, i) => pluck(f, i * 0.16, 0.17)),
};

export function play(name) {
  if (ready()) EFFECTS[name]?.();
}

export function isMuted() {
  return muted;
}

export function setMuted(value) {
  muted = value;
  try {
    localStorage.setItem('barva.muted', value ? '1' : '0');
  } catch {
    // Not remembered, that is all.
  }
}
