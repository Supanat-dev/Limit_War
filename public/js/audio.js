// Procedural sound system (Web Audio API) — every sound here is synthesized
// at runtime, so there are no audio files to load, license, or download.
// Must call unlock() from inside a user-gesture handler before any sound
// plays (browsers block audio until then).

const MUTE_KEY = 'lw_muted';
// overall loudness multiplier applied at the master bus (SFX + music both pass through it)
const MASTER_VOLUME = 1.8;

let ctx = null;
let masterGain = null;
let musicGain = null;
let sfxGain = null;
let muted = localStorage.getItem(MUTE_KEY) === '1';

let musicTimer = null;
let musicIdx = 0;
// wandering little melody over a minor scale — repeats, kept deliberately simple/unobtrusive
const MUSIC_SCALE = [220.00, 246.94, 261.63, 293.66, 329.63, 349.23, 392.00, 440.00];
const MUSIC_PATTERN = [0, 2, 4, 2, 5, 4, 2, 0, 3, 5, 7, 5, 4, 2, 1, 0];

function ensureCtx() {
  if (ctx) return ctx;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  ctx = new Ctor();
  masterGain = ctx.createGain();
  masterGain.gain.value = muted ? 0 : MASTER_VOLUME;
  masterGain.connect(ctx.destination);
  musicGain = ctx.createGain();
  musicGain.gain.value = 0.4;
  musicGain.connect(masterGain);
  sfxGain = ctx.createGain();
  sfxGain.gain.value = 1.0;
  sfxGain.connect(masterGain);
  return ctx;
}

function unlock() {
  ensureCtx();
  if (ctx && ctx.state === 'suspended') ctx.resume();
}

function setMuted(v) {
  muted = v;
  localStorage.setItem(MUTE_KEY, v ? '1' : '0');
  if (masterGain) masterGain.gain.setTargetAtTime(v ? 0 : MASTER_VOLUME, ctx.currentTime, 0.05);
}
function toggleMute() { setMuted(!muted); return muted; }
function isMuted() { return muted; }

// ---------- low-level synth helpers ----------

function tone(dest, freq, startAt, dur, opts = {}) {
  const { type = 'sine', gain = 0.25, glideTo = null, attack = 0.005 } = opts;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startAt);
  if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, startAt + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, startAt);
  g.gain.linearRampToValueAtTime(gain, startAt + attack);
  g.gain.exponentialRampToValueAtTime(0.001, startAt + dur);
  osc.connect(g).connect(dest);
  osc.start(startAt);
  osc.stop(startAt + dur + 0.02);
}

function noiseBurst(dest, startAt, dur, opts = {}) {
  const { gain = 0.25, filterFreq = 1200 } = opts;
  const size = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buffer = ctx.createBuffer(1, size, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < size; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const filt = ctx.createBiquadFilter();
  filt.type = 'lowpass';
  filt.frequency.value = filterFreq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, startAt);
  g.gain.exponentialRampToValueAtTime(0.001, startAt + dur);
  src.connect(filt).connect(g).connect(dest);
  src.start(startAt);
}

// ---------- sfx recipes ----------

const SFX = {
  correct(now) {
    tone(sfxGain, 660, now, 0.09, { type: 'triangle', gain: 0.22 });
    tone(sfxGain, 880, now + 0.07, 0.12, { type: 'triangle', gain: 0.22 });
  },
  wrong(now) {
    tone(sfxGain, 220, now, 0.22, { type: 'sawtooth', gain: 0.18, glideTo: 140 });
  },
  buy(now) {
    tone(sfxGain, 500, now, 0.06, { type: 'square', gain: 0.15 });
  },
  hit(now) {
    noiseBurst(sfxGain, now, 0.07, { gain: 0.14, filterFreq: 2500 });
  },
  unitDeath(now) {
    tone(sfxGain, 300, now, 0.14, { type: 'sawtooth', gain: 0.12, glideTo: 60 });
  },
  baseDamage(now) {
    tone(sfxGain, 150, now, 0.25, { type: 'sawtooth', gain: 0.22, glideTo: 90 });
    noiseBurst(sfxGain, now, 0.12, { gain: 0.12, filterFreq: 800 });
  },
  baseHeal(now) {
    tone(sfxGain, 523, now, 0.1, { type: 'sine', gain: 0.18 });
    tone(sfxGain, 659, now + 0.09, 0.14, { type: 'sine', gain: 0.18 });
  },
  wallBreak(now) {
    noiseBurst(sfxGain, now, 0.28, { gain: 0.28, filterFreq: 900 });
    tone(sfxGain, 120, now, 0.3, { type: 'square', gain: 0.15, glideTo: 40 });
  },
  eliminate(now) {
    [440, 370, 294, 220].forEach((f, i) =>
      tone(sfxGain, f, now + i * 0.12, 0.16, { type: 'sawtooth', gain: 0.2 }));
  },
  sabotageAlert(now) {
    tone(sfxGain, 700, now, 0.08, { type: 'square', gain: 0.16 });
    tone(sfxGain, 700, now + 0.14, 0.08, { type: 'square', gain: 0.16 });
  },
  go(now) {
    tone(sfxGain, 440, now, 0.16, { type: 'triangle', gain: 0.26, glideTo: 880 });
  },
  win(now) {
    [523.25, 659.25, 783.99, 1046.50].forEach((f, i) =>
      tone(sfxGain, f, now + i * 0.1, 0.22, { type: 'triangle', gain: 0.24 }));
  },
  lose(now) {
    [392, 349.23, 311.13, 261.63].forEach((f, i) =>
      tone(sfxGain, f, now + i * 0.16, 0.3, { type: 'sawtooth', gain: 0.18 }));
  },
  draw(now) {
    tone(sfxGain, 440, now, 0.3, { type: 'triangle', gain: 0.2 });
  },
};

// min gap (ms) between repeats of the same sfx — keeps 30+ simultaneous
// battles from turning into a wall of overlapping noise
const THROTTLE_MS = { hit: 140, unitDeath: 180, baseDamage: 500 };

const lastPlayed = {};

function play(name) {
  if (!ctx || muted || !SFX[name]) return;
  const gap = THROTTLE_MS[name];
  if (gap) {
    const now = performance.now();
    if (now - (lastPlayed[name] || 0) < gap) return;
    lastPlayed[name] = now;
  }
  SFX[name](ctx.currentTime);
}

// ---------- background music ----------

function startMusic() {
  if (!ctx || musicTimer) return;
  musicIdx = 0;
  musicTimer = setInterval(() => {
    const step = MUSIC_PATTERN[musicIdx % MUSIC_PATTERN.length];
    musicIdx++;
    if (muted) return;
    const now = ctx.currentTime;
    const freq = MUSIC_SCALE[step];
    tone(musicGain, freq, now, 0.22, { type: 'triangle', gain: 0.5, attack: 0.02 });
    if (musicIdx % 4 === 1) tone(musicGain, freq / 2, now, 0.35, { type: 'sine', gain: 0.4, attack: 0.02 });
  }, 260);
}

function stopMusic() {
  clearInterval(musicTimer);
  musicTimer = null;
}

// The home/lobby screens have no explicit "play" button to unlock audio from,
// so kick off music on whatever the player touches first (tap, type, etc).
function primeOnFirstInteraction() {
  const start = () => {
    unlock();
    startMusic();
  };
  document.addEventListener('pointerdown', start, { once: true });
  document.addEventListener('keydown', start, { once: true });
}
primeOnFirstInteraction();

export const Audio = { unlock, setMuted, toggleMute, isMuted, play, startMusic, stopMusic };
