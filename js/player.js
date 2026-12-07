// 参加者画面（スマホ）。名前でエントリーして、5択に答える。結果・順位表もこの画面に出る。
import { connectClient, keepAwake } from './backend.js';
import { $, esc, fmtSec, genId, confetti, DEFAULT_TITLE } from './common.js';

const params = new URLSearchParams(location.search);
let room = (params.get('room') || '').replace(/\D/g, '').slice(0, 4);
let db = null, me = null;
let st = {}, meta = {}, players = {};
let myAns = {};            // 問題番号 → {c, ms}（自分の回答。この端末にだけ保存）
let qKey = null, qT0 = 0, barTimer = null, shownKey = null, celebrated = false, started = false;

const myKey = () => `quiz-matsuri-player-${room}`;
const ansKey = () => `quiz-matsuri-ans-${room}`;
const base = () => `rooms/${room}`;
const app = $('#app');
const CH = ['①', '②', '③', '④', '⑤'];

async function init() {
  if (!room) { showEntry(); return; }
  app.innerHTML = '<p class="loading">大会につないでいます…</p>';
  try {
    await join();
  } catch (e) {
    showEntry(e.message, true);
    return;
  }
  try { me = JSON.parse(localStorage.getItem(myKey()) || 'null'); } catch { me = null; }
  if (me && !(await db.get(`${base()}/players/${me.pid}`))) me = null;
  if (me) start(); else showEntry();
}

async function join() {
  db = await connectClient(room, { onStatus: s => setNet(s) });
  try { myAns = JSON.parse(localStorage.getItem(ansKey()) || '{}') || {}; } catch { myAns = {}; }
}

function setNet(s) {
  document.body.classList.toggle('offline', s === 'lost');
}

function showEntry(err = '', askCode = false) {
  const needCode = !room || askCode;
  app.innerHTML = `
    <div class="entry">
      <div class="logo"><span class="logo-sub">全員参加！ 早押し5択</span><span class="logo-main">${esc(meta.title || DEFAULT_TITLE)}</span></div>
      <form id="f" class="card">
        ${needCode ? `<label>参加コード（4けた）<input id="code" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(room)}" required></label>` : `<p class="room">参加コード <b>${esc(room)}</b></p>`}
        <label>名前（ニックネーム）<input id="name" maxlength="12" autocomplete="nickname" placeholder="例：たろう" required></label>
        ${err ? `<p class="err">${esc(err)}</p>` : ''}
        <button class="btn-entry" type="submit">エントリー！</button>
      </form>
    </div>`;
  if (!needCode) db?.get(`${base()}/meta`).then(m => { const t = $('.entry .logo-main'); if (t && m?.title) t.textContent = m.title; });
  $('#f').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('.btn-entry');
    const name = $('#name').value.trim().slice(0, 12);
    if (!name) return;
    btn.disabled = true;
    btn.textContent = 'つないでいます…';
    if (needCode) {
      const code = ($('#code').value || '').replace(/\D/g, '').slice(0, 4);
      if (code !== room || !db) {
        room = code;
        try { await join(); } catch (er) { showEntry(er.message, true); $('#name').value = name; return; }
      }
      history.replaceState(null, '', `?room=${room}`);
    }
    const m = await db.get(`${base()}/meta`);
    me = { pid: genId(), name, created: m?.created || 0 };
    await db.set(`${base()}/players/${me.pid}`, { name, joined: Date.now() });
    localStorage.setItem(myKey(), JSON.stringify(me));
    keepAwake();
    start();
  });
}

function start() {
  if (started) return;
  started = true;
  keepAwake();
  db.listen(`${base()}/meta`, m => {
    meta = m || {};
    // 司会が「新しい大会」にしたら、名前の入力からやり直す
    if (me && meta.created && me.created && meta.created !== me.created) { resetMe(); return; }
    const t = $('.p-title'); if (t) t.textContent = meta.title || DEFAULT_TITLE;
  });
  db.listen(`${base()}/players`, p => {
    players = p || {};
    const n = Object.keys(players).length;
    const e = $('#np'); if (e) e.textContent = n;
    renderChips();
  });
  db.listen(`${base()}/state`, s => onState(s || {}));
}

function resetMe() {
  localStorage.removeItem(myKey());
  localStorage.removeItem(ansKey());
  location.reload();
}

function onState(s) {
  st = s;
  if (st.phase === 'question') {
    const k = `${st.q}-${st.startedAt}`;
    if (k !== qKey) { qKey = k; qT0 = performance.now(); }
  }
  render();
}

function header() {
  return `<header class="p-head"><span class="p-title">${esc(meta.title || DEFAULT_TITLE)}</span><span class="p-name">${esc(me.name)}</span></header>
  <div class="offline-bar">通信が切れました。つなぎ直しています…</div>`;
}

function rankRows(list, mine, kind) {
  return `<ol class="p-rank">${list.map((p, i) => {
    const rk = kind === 'fast' ? i + 1 : p.rank;
    const info = kind === 'fast' ? `${fmtSec(p.ms)}<small>秒</small>` : `${p.pts}<small>問</small> ${fmtSec(p.time)}<small>秒</small>`;
    return `<li class="${p.pid === mine ? 'me' : ''} ${rk === 1 ? 'top' : ''}" style="--d:${0.15 + i * 0.12}s"><span class="rk">${rk}</span><span class="nm">${esc(p.name)}</span><span class="tm">${info}</span></li>`;
  }).join('')}</ol>`;
}

const views = {
  lobby: () => `
    <div class="big-msg"><div class="em">エントリー完了！</div>
    <p class="who">${esc(me.name)} さん</p>
    <p>司会の合図でクイズが始まります。<br>この画面のままお待ちください。</p>
    <p class="count">いま <b id="np">${Object.keys(players).length}</b> 人がエントリー中</p>
    <div id="chips" class="chips small"></div></div>`,
  intro: () => `
    <div class="big-msg"><div class="em gold intro-pop">${st.q + 1 === st.total ? '最終問題' : `第${st.q + 1}問`}</div><p>まもなく問題が出ます！</p></div>`,
  question: () => {
    const Q = st.question || {};
    const a = myAns[st.q];
    if (a) return `
      <div class="qmini">Q${st.q + 1}. ${esc(Q.text)}</div>
      <div class="answered-card c${a.c + 1}"><p>回答しました！</p><div class="pick"><span class="num">${a.c + 1}</span>${esc(Q.choices?.[a.c])}</div><p class="time">${fmtSec(a.ms)} 秒</p></div>
      <p class="hint">正解発表を待ってください</p>`;
    return `
      <div class="qmini">Q${st.q + 1}. ${esc(Q.text)}</div>
      <div class="pbar"><i id="pbar"></i></div>
      <div class="p-choices">${(Q.choices || []).map((c, i) => `<button class="pch c${i + 1}" data-c="${i}"><span class="num">${i + 1}</span><span class="t">${esc(c)}</span></button>`).join('')}</div>`;
  },
  closed: () => {
    const a = myAns[st.q];
    return `<div class="big-msg"><div class="em red">そこまで！</div>${a ? `<p>あなたの回答：<b>${CH[a.c]} ${esc(st.question?.choices?.[a.c])}</b><br>${fmtSec(a.ms)} 秒</p>` : '<p>時間切れ…（未回答）</p>'}<p class="hint">正解は…</p></div>`;
  },
  reveal: () => {
    const r = st.result || {}, a = myAns[st.q];
    const right = `${CH[r.correct] || ''} ${esc(st.question?.choices?.[r.correct])}`;
    const foot = `<p class="sub">正解者 ${r.nCorrect || 0}人 / 回答 ${r.n || 0}人</p>${r.e ? `<p class="explain-p">${esc(r.e)}</p>` : ''}`;
    if (a && a.c === r.correct) {
      const idx = (r.list || []).findIndex(x => x.pid === me.pid);
      return `<div class="big-msg ok"><div class="mark">○</div><div class="em">正解！</div><p class="time">${fmtSec(a.ms)} 秒</p>${idx >= 0 ? `<p>正解者の中で <b>${idx + 1}番目</b> の速さ</p>` : ''}${foot}</div>`;
    }
    return `<div class="big-msg ng"><div class="mark">×</div><div class="em">${a ? 'ざんねん…' : '未回答'}</div><p>正解は <b>${right}</b></p>${foot}</div>`;
  },
  fastest: () => {
    const list = st.result?.list || [];
    const idx = list.findIndex(x => x.pid === me.pid);
    const top = list.slice(0, 10);
    const mine = idx >= 10 ? `<p class="mine-line">あなたは ${idx + 1}位（${fmtSec(list[idx].ms)}秒）</p>` : '';
    return `<div class="board-p"><h2 class="p-board-title">第${st.q + 1}問 早押しランキング</h2>
      ${top.length ? rankRows(top, me.pid, 'fast') + mine : '<div class="big-msg"><div class="em">正解者なし！</div></div>'}</div>`;
  },
  ranking: () => {
    const s = st.standings || [];
    const p = s.find(x => x.pid === me.pid);
    const top = s.slice(0, 10);
    const mine = p && !top.includes(p) ? `<p class="mine-line">あなたは ${p.rank}位（${p.pts}問・${fmtSec(p.time)}秒）</p>` : '';
    return `<div class="board-p"><h2 class="p-board-title">中間発表 <small>${st.q + 1}問終了</small></h2>${rankRows(top, me.pid, 'total')}${mine}</div>`;
  },
  final: () => {
    const s = st.standings || [];
    const step = st.step || 0;
    const card = (p, place, show) => p && show ? `
      <div class="p-podium p${place} ${p.pid === me.pid ? 'me' : ''} ${place === 1 ? 'winner' : ''}">
        <span class="place">${p.rank}位</span><span class="pname">${esc(p.name)}</span><span class="pinfo">${p.pts}問正解・${fmtSec(p.time)}秒</span>
      </div>` : (p ? `<div class="p-podium p${place} hidden"><span class="place">${place}位</span><span class="pname">？？？</span></div>` : '');
    const p = s.find(x => x.pid === me.pid);
    return `<div class="board-p"><h2 class="p-board-title">${step >= 3 ? '優勝は…' : '最終結果発表'}</h2>
      <div class="p-podiums">${card(s[0], 1, step >= 3)}${card(s[1], 2, step >= 2)}${card(s[2], 3, step >= 1)}</div>
      ${step >= 3 && p ? `<div class="final-me delay"><p class="rank-now">あなたは ${p.rank === 1 ? '🏆 優勝！' : `<b>${p.rank}</b> 位`}</p><p>${p.pts}問正解 ・ 合計 ${fmtSec(p.time)}秒</p><p>おつかれさまでした！</p></div>` : ''}</div>`;
  },
};

function renderChips() {
  const box = $('#chips');
  if (!box) return;
  const list = Object.values(players).sort((a, b) => (a.joined || 0) - (b.joined || 0));
  box.innerHTML = list.map(p => `<span class="chip">${esc(p.name)}</span>`).join('');
}

function render(force = false) {
  if (!me) return;
  const ph = st.phase || 'lobby';
  document.body.dataset.phase = ph;
  const a = myAns[st.q];
  const key = `${ph}:${st.q}:${st.step ?? ''}:${a ? a.c : '-'}`;
  if (key === shownKey && !force) return;
  shownKey = key;
  app.innerHTML = header() + `<main class="p-main">${(views[ph] || views.lobby)()}</main>`;
  if (ph === 'lobby') renderChips();
  clearInterval(barTimer);
  if (ph === 'question' && !a) {
    app.querySelectorAll('.pch').forEach(b => b.addEventListener('click', () => answer(Number(b.dataset.c))));
    barTimer = setInterval(updateBar, 100);
    updateBar();
  }
  if (ph === 'reveal' && a && a.c === st.result?.correct && navigator.vibrate) navigator.vibrate([40, 60, 40]);
  if (ph === 'final' && (st.step || 0) >= 3 && !celebrated) {
    const p = (st.standings || []).find(x => x.pid === me.pid);
    if (p && p.rank <= 3) { celebrated = true; setTimeout(() => confetti(120), 2700); }
  }
}

function leftMs() { return (st.duration || 10) * 1000 - (performance.now() - qT0); }

function updateBar() {
  const left = leftMs();
  const bar = $('#pbar');
  if (bar) bar.style.width = Math.max(0, left / ((st.duration || 10) * 1000) * 100) + '%';
  if (left <= 0) {
    clearInterval(barTimer);
    app.querySelectorAll('.pch').forEach(b => (b.disabled = true));
  }
}

function answer(c) {
  const q = st.q;
  if (st.phase !== 'question' || myAns[q] || leftMs() <= 0) return;
  const ms = Math.round(performance.now() - qT0);
  myAns[q] = { c, ms };
  localStorage.setItem(ansKey(), JSON.stringify(myAns));
  if (navigator.vibrate) navigator.vibrate(30);
  db.set(`${base()}/answers/${q}/${me.pid}`, { c, ms });
  render(true);
}

init();
