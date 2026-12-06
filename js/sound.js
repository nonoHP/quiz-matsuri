// 効果音。すべてブラウザの中で作るオリジナルの音（音源ファイルは使わない）
let ctx = null, master = null, noiseBuf = null, muted = false;
let thinkTimer = null, thinkNext = 0, thinkStep = 0;

const N = m => 440 * Math.pow(2, (m - 69) / 12); // MIDI番号→周波数

export function unlock() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0.7;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp);
    comp.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
}
export const ready = () => !!ctx && !muted;
export function setMuted(v) { muted = v; if (master) master.gain.value = v ? 0 : 0.7; if (v) thinkStop(); }
export const isMuted = () => muted;

function osc(type, f, t, dur, { gain = 0.2, attack = 0.01, release = 0.08, detune = 0, filter = null, slide = null } = {}) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
  o.detune.value = detune;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.setValueAtTime(gain, t + Math.max(attack, dur - release));
  g.gain.linearRampToValueAtTime(0, t + dur);
  let node = o;
  if (filter) {
    const fl = ctx.createBiquadFilter();
    fl.type = 'lowpass';
    fl.frequency.setValueAtTime(filter[0], t);
    fl.frequency.linearRampToValueAtTime(filter[1], t + Math.min(0.12, dur));
    fl.Q.value = 1.5;
    o.connect(fl);
    node = fl;
  }
  node.connect(g);
  g.connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}
// 金管っぽい音（のこぎり波を3本少しずらす）
function brass(m, t, dur, gain = 0.06) {
  for (const d of [-9, 0, 9]) osc('sawtooth', N(m), t, dur, { gain, attack: 0.025, release: 0.12, detune: d, filter: [500, 3800] });
}
const chord = (ms, t, dur, g) => ms.forEach(m => brass(m, t, dur, g));

function noise(t, dur, { gain = 0.3, hp = 1200, lp = 16000 } = {}) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  const h = ctx.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = hp;
  const l = ctx.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = lp;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(h); h.connect(l); l.connect(g); g.connect(master);
  s.start(t, Math.random() * 1.5);
  s.stop(t + dur + 0.02);
}
function kick(t, gain = 0.7) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.setValueAtTime(140, t);
  o.frequency.exponentialRampToValueAtTime(38, t + 0.18);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + 0.32);
}
const cymbal = (t, dur = 1.6, gain = 0.25) => noise(t, dur, { gain, hp: 5000 });
const snare = (t, gain = 0.25) => { noise(t, 0.12, { gain, hp: 1500, lp: 9000 }); osc('triangle', 190, t, 0.08, { gain: gain * 0.6 }); };

function play(fn) { if (!ready()) return; fn(ctx.currentTime + 0.03); }

// オープニング（エントリー開始・大会スタート）
export const fanfare = () => play(t => {
  [67, 67, 67].forEach((m, i) => brass(m, t + i * 0.13, 0.11));
  brass(72, t + 0.39, 0.32);
  brass(76, t + 0.74, 0.14);
  brass(79, t + 0.9, 0.14);
  chord([60, 64, 67, 72, 76], t + 1.06, 1.5, 0.05);
  kick(t + 0.39); kick(t + 1.06); cymbal(t + 1.06, 2);
  [0, 0.13, 0.26].forEach(d => snare(t + d, 0.12));
});

// 「第◯問」のジングル
export const stinger = () => play(t => {
  chord([62, 66, 69], t, 0.14, 0.06);
  chord([67, 71, 74, 79], t + 0.18, 0.9, 0.055);
  kick(t); kick(t + 0.18); cymbal(t + 0.18, 1.4, 0.2);
});

// 問題が出たとき
export const questionUp = () => play(t => {
  [72, 76, 79, 84].forEach((m, i) => osc('square', N(m), t + i * 0.06, 0.09, { gain: 0.07 }));
  osc('sine', N(96), t + 0.26, 0.4, { gain: 0.12 });
});

// 考える時間のBGM（低い刻み＋ハイハット）
export function thinkStart() {
  if (!ready() || thinkTimer) return;
  thinkNext = ctx.currentTime + 0.05;
  thinkStep = 0;
  const bassLine = [45, 45, 57, 45, 48, 45, 57, 47];
  thinkTimer = setInterval(() => {
    while (thinkNext < ctx.currentTime + 0.2) {
      const s = thinkStep % 16, t = thinkNext;
      if (s % 2 === 0) osc('sawtooth', N(bassLine[(s / 2) % 8]), t, 0.11, { gain: 0.09, filter: [300, 900] });
      if (s % 4 === 2) noise(t, 0.04, { gain: 0.08, hp: 7000 });
      if (s % 8 === 0) kick(t, 0.35);
      if (s === 12) snare(t, 0.08);
      thinkNext += 0.125;
      thinkStep++;
    }
  }, 50);
}
export function thinkStop() { clearInterval(thinkTimer); thinkTimer = null; }

// 残り5秒のカウント音
export const tick = urgent => play(t => osc('square', urgent ? 1568 : 1046, t, 0.07, { gain: urgent ? 0.12 : 0.08 }));

// 時間切れ（ブザー）
export const timeUp = () => play(t => {
  thinkStop();
  osc('square', 196, t, 0.75, { gain: 0.1 });
  osc('square', 207, t, 0.75, { gain: 0.1 });
});

// ためのドラムロール（秒数）→ 終わりにシンバル
export function drumroll(sec = 2) {
  if (!ready()) return Promise.resolve();
  const t0 = ctx.currentTime + 0.03;
  for (let x = 0; x < sec; x += 0.045) snare(t0 + x, 0.06 + 0.22 * (x / sec));
  cymbal(t0 + sec, 1.8, 0.3); kick(t0 + sec);
  return new Promise(r => setTimeout(r, sec * 1000));
}

// 正解発表（ピンポーン＋ジャン）
export const correct = () => play(t => {
  osc('sine', N(88), t, 0.35, { gain: 0.25, release: 0.2 });
  osc('sine', N(84), t + 0.32, 0.7, { gain: 0.25, release: 0.5 });
  chord([72, 76, 79], t + 0.32, 0.5, 0.04);
});

// ランキングが1行出るたび
export const pop = (i = 0) => play(t => osc('sine', N(76 + (i % 5) * 2), t, 0.12, { gain: 0.12, slide: N(88) }));

// エントリーがあったとき
export const entry = () => play(t => {
  osc('sine', N(91), t, 0.1, { gain: 0.1 });
  osc('sine', N(96), t + 0.08, 0.18, { gain: 0.1 });
});

// 優勝！
export const winner = () => play(t => {
  chord([65, 69, 72], t, 0.35, 0.05);
  chord([67, 71, 74], t + 0.38, 0.35, 0.05);
  chord([72, 76, 79, 84], t + 0.76, 2.2, 0.05);
  [84, 88, 91, 96].forEach((m, i) => brass(m, t + 0.76 + i * 0.12, 0.5, 0.035));
  kick(t); kick(t + 0.38); kick(t + 0.76); cymbal(t + 0.76, 2.6, 0.35);
});
