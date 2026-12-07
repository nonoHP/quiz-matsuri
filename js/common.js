// 司会画面と参加者画面で共通の小道具
export const $ = s => document.querySelector(s);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 秒の表示（小数2けた）
export const fmtSec = ms => (Math.max(0, Number(ms) || 0) / 1000).toFixed(2);

export const DEFAULT_TITLE = 'ゴールデン クイズ祭';

// タイムの表示「分:秒.1/100秒」（例 0:40.19）
export function fmtTime(ms) {
  const t = Math.max(0, Math.round((Number(ms) || 0) / 10));
  const cs = t % 100, s = Math.floor(t / 100) % 60, m = Math.floor(t / 6000);
  return `${m}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

// 成績の一覧（司会・参加者で共通）。
// kind 'fast'：その問題の正解者を速い順（{pid, name, ms}）／'total'：全員の成績（{pid, name, pts, time, rank}）
// mine：自分の pid（参加者の画面で自分の行を光らせる）
export function scoreRows(list, { kind, mine = null } = {}) {
  const delay = i => (i < 10 ? 0.3 + i * 0.22 : 2.5 + (i - 10) * 0.04).toFixed(2);
  const head = `<li class="head"><span class="rk">順位</span><span class="nm">名前</span>${kind === 'total' ? '<span class="pt">正解</span>' : ''}<span class="tm">${kind === 'total' ? '合計タイム' : 'タイム'}</span></li>`;
  const rows = list.map((p, i) => {
    const rk = kind === 'fast' ? i + 1 : p.rank;
    const pt = kind === 'total' ? `<span class="pt"><b>${p.pts}</b>問</span>` : '';
    const tm = fmtTime(kind === 'fast' ? p.ms : p.time);
    return `<li class="${rk === 1 ? 'top' : ''} ${mine && p.pid === mine ? 'me' : ''}" style="--d:${delay(i)}s"><span class="rk">${rk}</span><span class="nm">${esc(p.name)}</span>${pt}<span class="tm">${tm}</span></li>`;
  }).join('');
  return `<ol class="score-list ${kind}">${head}${rows}</ol>`;
}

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
