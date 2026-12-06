// 参加者画面（スマホ）。名前でエントリーして、5択に答える。
import { connect, isDemo } from './backend.js';
import { $, esc, fmtSec, genId, confetti, DEFAULT_TITLE } from './common.js';

const params = new URLSearchParams(location.search);
let room = (params.get('room') || '').replace(/\D/g, '').slice(0, 4);
let db, me = null;
let st = {}, meta = {}, myScore = null, nP = 0;
const myAns = {};          // 問題番号 → {c, ms}
let qKey = null, qT0 = 0, barTimer = null, shownKey = null, celebrated = false;

const myKey = () => `quiz-matsuri-player-${room}`;
const base = () => `rooms/${room}`;
const app = $('#app');

async function init() {
  try {
    db = await connect();
  } catch (e) {
    app.innerHTML = `<div class="card"><h2>つながりませんでした</h2><p>${esc(e.message)}</p></div>`;
    return;
  }
  if (room) {
    try { me = JSON.parse(localStorage.getItem(myKey()) || 'null'); } catch { me = null; }
    if (me && !(await db.get(`${base()}/players/${me.pid}`))) me = null;
  }
  if (me) start(); else showEntry();
}

// 入口に、司会が付けた大会名を出す
async function showTitle() {
  if (!room) return;
  const m = await db.get(`${base()}/meta`);
  const t = $('.entry .logo-main');
  if (t && m?.title) t.textContent = m.title;
}

function showEntry(err = '') {
  app.innerHTML = `
    <div class="entry">
      <div class="logo"><span class="logo-sub">全員参加！ 早押し5択</span><span class="logo-main">${esc(DEFAULT_TITLE)}</span></div>
      <form id="f" class="card">
        ${room ? `<p class="room">参加コード <b>${esc(room)}</b></p>` : `<label>参加コード（4けた）<input id="code" inputmode="numeric" maxlength="4" autocomplete="off" required></label>`}
        <label>名前（ニックネーム）<input id="name" maxlength="12" autocomplete="nickname" placeholder="例：たろう" required></label>
        ${err ? `<p class="err">${esc(err)}</p>` : ''}
        <button class="btn-entry" type="submit">エントリー！</button>
        ${isDemo ? '<p class="demo-note">お試しモード：司会画面と同じブラウザで開いてください</p>' : ''}
      </form>
    </div>`;
  $('#name').focus();
  showTitle();
  $('#f').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.submitter || $('.btn-entry');
    btn.disabled = true;
    if (!room) room = ($('#code').value || '').replace(/\D/g, '');
    const name = $('#name').value.trim().slice(0, 12);
    if (!name) { btn.disabled = false; return; }
    const s = await db.get(`${base()}/state`);
    if (!s) { room = params.get('room') ? room : ''; showEntry('その参加コードの大会が見つかりません'); return; }
    me = { pid: genId(), name };
    await db.set(`${base()}/players/${me.pid}`, { name, joined: Date.now() });
    localStorage.setItem(myKey(), JSON.stringify(me));
    if (!params.get('room')) history.replaceState(null, '', `?room=${room}`);
    start();
  });
}

function start() {
  db.listen(`${base()}/meta`, m => { meta = m || {}; const t = $('.p-title'); if (t) t.textContent = meta.title || DEFAULT_TITLE; });
  db.listen(`${base()}/players`, p => {
    nP = p ? Object.keys(p).length : 0;
    const e = $('#np'); if (e) e.textContent = nP;
    // 司会が「新しい大会」にしたなどで自分が消えたら、エントリーからやり直す
    if (p && me && !p[me.pid]) { localStorage.removeItem(myKey()); location.reload(); }
  });
  db.listen(`${base()}/scores/${me.pid}`, s => { myScore = s; });
  db.listen(`${base()}/state`, s => onState(s || {}));
}

function onState(s) {
  st = s;
  const ph = st.phase;
  if (ph === 'question') {
    const k = `${st.q}-${st.startedAt}`;
    if (k !== qKey) { qKey = k; qT0 = performance.now(); }
  }
  // 読み込み直したときは、自分の回答をデータから取り戻す
  if (['question', 'closed', 'reveal', 'fastest'].includes(ph) && myAns[st.q] === undefined) {
    const q = st.q;
    myAns[q] = null;
    db.get(`${base()}/answers/${q}/${me.pid}`).then(a => { if (a) { myAns[q] = a; render(true); } });
  }
  render();
}

function header() {
  return `<header class="p-head"><span class="p-title">${esc(meta.title || DEFAULT_TITLE)}</span><span class="p-name">${esc(me.name)}</span></header>`;
}

const CH = ['①', '②', '③', '④', '⑤'];

const views = {
  lobby: () => `
    <div class="big-msg"><div class="em">エントリー完了！</div>
    <p class="who">${esc(me.name)} さん</p>
    <p>司会の合図でクイズが始まります。<br>この画面のままお待ちください。</p>
    <p class="count">いま <b id="np">${nP}</b> 人がエントリー中</p></div>`,
  intro: () => `
    <div class="big-msg"><div class="em gold">${st.q + 1 === st.total ? '最終問題' : `第${st.q + 1}問`}</div><p>前の画面に注目！</p></div>`,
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
    return `<div class="big-msg"><div class="em red">そこまで！</div>${a ? `<p>あなたの回答：<b>${CH[a.c]} ${esc(st.question?.choices?.[a.c])}</b><br>${fmtSec(a.ms)} 秒</p>` : '<p>時間切れ…（未回答）</p>'}</div>`;
  },
  reveal: () => {
    const r = st.result || {}, a = myAns[st.q];
    const right = `${CH[r.correct] || ''} ${esc(st.question?.choices?.[r.correct])}`;
    if (a && a.c === r.correct) {
      const idx = (r.list || []).findIndex(x => x.pid === me.pid);
      return `<div class="big-msg ok"><div class="mark">○</div><div class="em">正解！</div><p class="time">${fmtSec(a.ms)} 秒</p>${idx >= 0 ? `<p>正解者 ${r.nCorrect}人中 <b>${idx + 1}番目</b> の速さ</p>` : ''}</div>`;
    }
    return `<div class="big-msg ng"><div class="mark">×</div><div class="em">${a ? 'ざんねん…' : '未回答'}</div><p>正解は <b>${right}</b></p></div>`;
  },
  fastest: () => {
    const list = st.result?.list || [];
    const idx = list.findIndex(x => x.pid === me.pid);
    if (idx >= 0 && idx < 10) return `<div class="big-msg ok"><div class="em gold">早押し ${idx + 1}位！</div><p>前の画面に名前が出ています！</p></div>`;
    return `<div class="big-msg"><div class="em">早押しランキング発表中</div><p>前の画面に注目！</p>${idx >= 0 ? `<p>あなたは正解者のうち ${idx + 1}番目でした</p>` : ''}</div>`;
  },
  ranking: () => {
    const p = (st.standings || []).find(x => x.pid === me.pid);
    return `<div class="big-msg"><div class="em gold">中間発表</div>${p ? `<p class="rank-now">あなたは <b>${p.rank}</b> 位</p><p>${p.pts}問正解 ・ 合計 ${fmtSec(p.time)}秒</p>` : '<p>まだ順位がありません</p>'}</div>`;
  },
  final: () => {
    if ((st.step || 0) < 3) return `<div class="big-msg"><div class="em gold">最終結果発表</div><p>前の画面に注目！</p></div>`;
    const p = (st.standings || []).find(x => x.pid === me.pid);
    return `<div class="big-msg final-me delay"><div class="em gold">最終結果</div>${p ? `<p class="rank-now">${p.rank === 1 ? '🏆 優勝！ 🏆' : `<b>${p.rank}</b> 位`}</p><p>${p.pts}問正解 ・ 合計 ${fmtSec(p.time)}秒</p>` : ''}<p>おつかれさまでした！</p></div>`;
  },
};

function render(force = false) {
  if (!me) return;
  const ph = st.phase || 'lobby';
  document.body.dataset.phase = ph;
  const a = myAns[st.q];
  const key = `${ph}:${st.q}:${st.step ?? ''}:${a ? a.c : '-'}`;
  if (key === shownKey && !force) return;
  shownKey = key;
  app.innerHTML = header() + `<main class="p-main">${(views[ph] || views.lobby)()}</main>`;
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
  if (navigator.vibrate) navigator.vibrate(30);
  db.set(`${base()}/answers/${q}/${me.pid}`, { c, ms }).catch(() => {});
  render(true);
}

init();
