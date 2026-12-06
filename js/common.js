// 司会画面と参加者画面で共通の小道具
export const $ = s => document.querySelector(s);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 秒の表示（小数2けた）
export const fmtSec = ms => (Math.max(0, Number(ms) || 0) / 1000).toFixed(2);

export const DEFAULT_TITLE = 'ゴールデン クイズ祭';

export function genId(n = 10) {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const r = crypto.getRandomValues(new Uint8Array(n));
  for (const x of r) s += a[x % a.length];
  return s;
}

// 順位づけ：正解数が多い順 → 同じなら正解した問題の合計時間が短い順
export function rankPlayers(players, scores) {
  const arr = Object.entries(players || {}).map(([pid, p]) => ({
    pid, name: p?.name || '？',
    pts: scores?.[pid]?.pts || 0,
    time: scores?.[pid]?.time || 0,
  }));
  arr.sort((a, b) => b.pts - a.pts || a.time - b.time);
  let rank = 0, prev = null;
  arr.forEach((p, i) => {
    if (!prev || p.pts !== prev.pts || p.time !== prev.time) rank = i + 1;
    p.rank = rank;
    prev = p;
  });
  return arr;
}

export function confetti(n = 160) {
  const colors = ['#fde68a', '#ca8a04', '#dc2626', '#2563eb', '#16a34a', '#ffffff', '#9333ea', '#f97316'];
  const box = document.createElement('div');
  box.className = 'confetti';
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    const w = 6 + Math.random() * 8;
    p.style.left = Math.random() * 100 + 'vw';
    p.style.width = w + 'px';
    p.style.height = w * (1.4 + Math.random()) + 'px';
    p.style.background = colors[i % colors.length];
    p.style.animationDuration = 2.6 + Math.random() * 2.6 + 's';
    p.style.animationDelay = Math.random() * 1.5 + 's';
    p.style.setProperty('--r', (Math.random() * 720 - 360) + 'deg');
    p.style.setProperty('--x', (Math.random() * 30 - 15) + 'vw');
    box.appendChild(p);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 8000);
}
