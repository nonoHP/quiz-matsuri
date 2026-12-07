// 司会画面（司会のスマホ＝親機）。進行・採点・ランキングはすべてここで行う。
import { connectHost, keepAwake } from './backend.js';
import { QUESTIONS } from './questions.js';
import * as S from './sound.js';
import { $, esc, fmtSec, confetti, rankPlayers, DEFAULT_TITLE } from './common.js';

const ROOM_KEY = 'quiz-matsuri-host-room';
const MID_EVERY = 5; // 何問ごとに中間発表を入れるか

let db, room;
let st = {}, meta = {}, players = {}, scores = {};
let answeredCount = 0, ansQ = null, unsubAns = null;
let tickTimer = null, autoTimer = null, lastTick = -1, busy = false, shownSeq = null, prevN = null;
let net = { server: false, phones: 0 };

const base = () => `rooms/${room}`;
const joinUrl = () => new URL(`index.html?room=${room}`, location.href).href;
const nPlayers = () => Object.keys(players).length;
const total = () => QUESTIONS.length;

async function setState(patch) {
  await db.update(`${base()}/state`, { ...patch, seq: (st.seq || 0) + 1 });
}

// ---------- 起動 ----------
async function init() {
  $('#stage').innerHTML = '<div class="panel msg"><h2>準備中…</h2></div>';
  try {
    await openRoom();
  } catch (e) {
    $('#stage').innerHTML = `<div class="panel msg"><h2>つながりませんでした</h2><p>${esc(e.message || e.type || e)}</p><p>電波のよい所で、ページを開き直してください。</p></div>`;
    return;
  }
  if (!(await db.get(`${base()}/state`))) await initRoom();

  db.listen(`${base()}/meta`, m => { meta = m || {}; renderHud(); if (st.phase === 'lobby') { const l = $('.logo-main'); if (l) l.textContent = meta.title || DEFAULT_TITLE; } syncTitleInput(); });
  db.listen(`${base()}/players`, p => {
    players = p || {};
    const n = nPlayers();
    if (prevN !== null && n > prevN && st.phase === 'lobby') S.entry();
    prevN = n;
    renderChips();
    document.querySelectorAll('.np').forEach(e => (e.textContent = n));
    const np = $('#nPlayers'); if (np) np.textContent = n;
  });
  db.listen(`${base()}/scores`, s => { scores = s || {}; });
  db.listen(`${base()}/state`, s => { st = s || {}; render(); });

}

// 参加コードを決めて親機になる。前回の大会があれば続きから（読み込み直したとき）
// 参加コードは一度決めたら変えない（印刷したQRをずっと使えるように）。
// host.html?room=1234 で開くと、そのコードを使う（司会のスマホを替えるとき用）。
async function openRoom() {
  const fromUrl = (new URLSearchParams(location.search).get('room') || '').replace(/\D/g, '');
  let code = fromUrl.length === 4 ? fromUrl : localStorage.getItem(ROOM_KEY);
  const fixed = !!code;
  const onStatus = s => { net = s; renderNet(); };
  for (let attempt = 0; attempt < 12; attempt++) {
    if (!code) code = String(Math.floor(1000 + Math.random() * 9000));
    try {
      db = await connectHost(code, { onStatus });
      room = code;
      localStorage.setItem(ROOM_KEY, room);
      return;
    } catch (e) {
      if (e?.type !== 'unavailable-id') throw e;
      if (!fixed) { code = null; continue; } // 初めて決めるときは別の番号で
      // 読み込み直した直後は、前の接続が仲介サーバーに少し残るので待ってやり直す
      $('#stage').innerHTML = `<div class="panel msg"><h2>準備中…</h2><p>参加コード ${esc(code)} の準備をしています（${attempt + 1}）</p></div>`;
      await new Promise(r => setTimeout(r, 4000));
    }
  }
  throw new Error(`参加コード ${code} は使用中です。ほかのタブやスマホで司会画面が開いていないか確かめて、閉じてから開き直してください。`);
}

function renderNet() {
  const e = $('#net');
  if (!e) return;
  e.textContent = net.server ? `📶 ${net.phones}台` : '⚠ 通信待ち';
  e.classList.toggle('bad', !net.server);
}

async function initRoom(keep = {}) {
  await db.update(`rooms/${room}`, {
    meta: { title: keep.title || DEFAULT_TITLE, created: Date.now() },
    state: { phase: 'lobby', seq: (keep.seq || 0) + 1, q: 0, total: total(), duration: keep.duration || 10 },
  });
}

// ---------- 進行 ----------
async function next() {
  if (busy) return;
  busy = true;
  clearTimeout(autoTimer);
  try {
    switch (st.phase) {
      case 'lobby': S.fanfare(); await toIntro(0); break;
      case 'intro': await toQuestion(); break;
      case 'question': await toClosed(); break;
      case 'closed': await toReveal(); break;
      case 'reveal': await toFastest(); break;
      case 'fastest': {
        const q = st.q;
        if (q + 1 >= total()) await toFinal();
        else if ((q + 1) % MID_EVERY === 0) await toRanking();
        else await toIntro(q + 1);
        break;
      }
      case 'ranking': await toIntro(st.q + 1); break;
      case 'final': if ((st.step || 0) < 3) await finalStep((st.step || 0) + 1); break;
    }
  } finally {
    busy = false;
  }
}

async function toIntro(q) {
  const fromLobby = st.phase === 'lobby'; // 最初の1問はオープニングの音が終わるのを待つ
  setTimeout(() => S.stinger(), fromLobby ? 1800 : 0);
  await setState({ phase: 'intro', q, question: null, result: null, standings: null });
  autoTimer = setTimeout(() => { if (st.phase === 'intro' && st.q === q) next(); }, fromLobby ? 4200 : 2600);
}

async function toQuestion() {
  const Q = QUESTIONS[st.q];
  S.questionUp();
  lastTick = -1;
  await setState({ phase: 'question', question: { text: Q.q, choices: Q.c }, startedAt: Date.now() });
}

async function toClosed() {
  S.timeUp();
  await setState({ phase: 'closed' });
}

async function toReveal() {
  const q = st.q, Q = QUESTIONS[q];
  const ans = (await db.get(`${base()}/answers/${q}`)) || {};
  const counts = [0, 0, 0, 0, 0];
  const list = [];
  for (const [pid, a] of Object.entries(ans)) {
    if (!a || typeof a.c !== 'number' || a.c < 0 || a.c > 4) continue;
    counts[a.c]++;
    if (a.c === Q.a) {
      const ms = Math.max(0, Math.min(Number(a.ms) || 0, st.duration * 1000));
      list.push({ pid, name: players[pid]?.name || '？', ms });
    }
  }
  list.sort((x, y) => x.ms - y.ms);
  // 同じ問題を二重に採点しない
  if ((st.scored ?? -1) < q) {
    const cur = (await db.get(`${base()}/scores`)) || {};
    const upd = {};
    for (const r of list) {
      const s = cur[r.pid] || { pts: 0, time: 0 };
      upd[r.pid] = { pts: s.pts + 1, time: s.time + r.ms };
    }
    if (Object.keys(upd).length) await db.update(`${base()}/scores`, upd);
  }
  await S.drumroll(1.2);
  S.correct();
  await setState({
    phase: 'reveal', scored: q,
    result: { correct: Q.a, counts, n: Object.keys(ans).length, nCorrect: list.length, list: list.slice(0, 60), e: Q.e || '' },
  });
}

async function toFastest() {
  const n = Math.min(10, (st.result?.list || []).length);
  for (let i = 0; i < n; i++) setTimeout(() => S.pop(i), 300 + i * 260);
  if (n) setTimeout(() => S.correct(), 300 + n * 260 + 200);
  await setState({ phase: 'fastest' });
}

async function standingsNow() {
  const sc = (await db.get(`${base()}/scores`)) || {};
  return rankPlayers(players, sc).slice(0, 60);
}

async function toRanking() {
  const standings = await standingsNow();
  const n = Math.min(10, standings.length);
  for (let i = 0; i < n; i++) setTimeout(() => S.pop(i), 300 + i * 260);
  await setState({ phase: 'ranking', standings });
}

async function toFinal() {
  const standings = await standingsNow();
  S.fanfare();
  await setState({ phase: 'final', step: 0, standings });
}

async function finalStep(step) {
  if (step < 3) { S.stinger(); await setState({ step }); return; }
  await setState({ step: 3 });
  await S.drumroll(2.6);
  S.winner();
  confetti(220);
}

// ---------- タイマー・回答数 ----------
function ensureTimers() {
  const ph = st.phase;
  if (ph === 'question' && !tickTimer) {
    tickTimer = setInterval(tickLoop, 100);
    S.thinkStart();
  }
  if (ph !== 'question' && tickTimer) {
    clearInterval(tickTimer); tickTimer = null;
    S.thinkStop();
  }
  const wantAns = (ph === 'question' || ph === 'closed') ? st.q : null;
  if (wantAns !== ansQ) {
    if (unsubAns) unsubAns();
    unsubAns = null; ansQ = wantAns; answeredCount = 0;
    if (wantAns !== null) {
      unsubAns = db.listen(`${base()}/answers/${wantAns}`, a => {
        answeredCount = a ? Object.keys(a).length : 0;
        const e = $('#answered'); if (e) e.textContent = answeredCount;
      });
    }
  }
}

function tickLoop() {
  if (st.phase !== 'question') return;
  const dur = (st.duration || 10) * 1000;
  const left = st.startedAt + dur - Date.now();
  const sec = Math.max(0, Math.ceil(left / 1000));
  const t = $('#timer');
  if (t) {
    t.querySelector('b').textContent = sec;
    t.style.setProperty('--p', Math.max(0, left) / dur);
    t.classList.toggle('urgent', sec <= 3);
  }
  if (sec !== lastTick) { lastTick = sec; if (sec <= 5 && sec > 0) S.tick(sec <= 3); }
  const allIn = nPlayers() > 0 && answeredCount >= nPlayers();
  if ((left <= 0 || allIn) && !busy) next();
}

// ---------- 画面 ----------
function logoHtml(cls = '') {
  return `<div class="logo ${cls}"><span class="logo-sub">全員参加！ 早押し5択</span><span class="logo-main">${esc(meta.title || DEFAULT_TITLE)}</span></div>`;
}

function renderHud() {
  const ph = st.phase || 'lobby';
  const qtxt = ph === 'lobby' || ph === 'final' ? '' : `<span class="hud-q">第${(st.q || 0) + 1}問 <small>/ 全${total()}問</small></span>`;
  $('#hud').innerHTML = `<span class="hud-title">${esc(meta.title || DEFAULT_TITLE)}</span>${qtxt}<span class="hud-code">参加コード <b>${esc(room)}</b> ・ <span class="np">${nPlayers()}</span>人 <span id="net" class="net"></span></span>`;
  renderNet();
}

const views = {
  lobby() {
    return `<section class="lobby">
      ${logoHtml('big')}
      <div class="lobby-grid">
        <div class="panel join">
          <div class="qr" id="qr"></div>
          <p class="lead">スマホで読み取ってエントリー！</p>
          <p class="url">${esc(joinUrl())}</p>
          <div class="join-btns">
            <button id="share" class="share" type="button">参加URLを送る（LINEなど）</button>
            <a class="print-btn" href="print.html?room=${esc(room)}&t=${encodeURIComponent(meta.title || DEFAULT_TITLE)}" target="_blank" rel="noopener">QRを印刷</a>
          </div>
          <p class="fixed-note">参加コード <b>${esc(room)}</b> は「新しい大会」でも変わりません。印刷したQRはずっと使えます。</p>
        </div>
        <div class="panel entries">
          <h2>エントリー <b id="nPlayers">${nPlayers()}</b> 人</h2>
          <div id="chips" class="chips"></div>
        </div>
      </div>
    </section>`;
  },
  intro() {
    const last = st.q + 1 === total();
    return `<section class="intro">
      <div class="intro-label">${last ? '最終問題' : `第<b>${st.q + 1}</b>問`}</div>
      <div class="intro-sub">${last ? 'ラストチャンス！' : '早押し5択クイズ'}</div>
    </section>`;
  },
  question() {
    const Q = st.question || {};
    const closed = st.phase === 'closed';
    return `<section class="question">
      <div class="panel qtext"><span class="qno">Q${st.q + 1}</span>${esc(Q.text)}</div>
      <div class="qbody">
        <div class="choices">${(Q.choices || []).map((c, i) => `
          <div class="ch c${i + 1}" style="--d:${0.15 + i * 0.09}s"><span class="num">${i + 1}</span><span class="t">${esc(c)}</span></div>`).join('')}
        </div>
        <div class="side">
          <div id="timer" class="timer ${closed ? 'urgent' : ''}" style="--p:${closed ? 0 : 1}"><b>${closed ? 0 : st.duration}</b><small>秒</small></div>
          <div class="answered">回答<br><b id="answered">${answeredCount}</b> / <span class="np">${nPlayers()}</span>人</div>
        </div>
      </div>
      ${closed ? '<div class="stamp">そこまで！</div>' : ''}
    </section>`;
  },
  reveal() {
    const Q = st.question || {}, r = st.result || {};
    const counts = r.counts || [0, 0, 0, 0, 0];
    const n = Math.max(1, r.n || 0);
    return `<section class="question reveal">
      <div class="panel qtext small"><span class="qno">Q${st.q + 1}</span>${esc(Q.text)}</div>
      <div class="choices wide">${(Q.choices || []).map((c, i) => {
        const pct = Math.round((counts[i] || 0) / n * 100);
        return `<div class="ch c${i + 1} ${i === r.correct ? 'correct' : 'dim'}" style="--d:0s">
          <span class="num">${i + 1}</span><span class="t">${esc(c)}</span>
          <span class="bar"><i style="--w:${pct}%"></i></span><span class="cnt">${counts[i] || 0}人<small>${pct}%</small></span>
        </div>`;
      }).join('')}</div>
      <div class="reveal-foot">
        <span class="pill">正解者 <b>${r.nCorrect || 0}</b>人 / 回答 ${r.n || 0}人</span>
        ${r.e ? `<span class="explain">${esc(r.e)}</span>` : ''}
      </div>
    </section>`;
  },
  fastest() {
    const list = (st.result?.list || []).slice(0, 10);
    const n = list.length;
    return `<section class="board">
      <h2 class="board-title">第${st.q + 1}問 早押しランキング</h2>
      ${n ? `<ol class="rank-list">${list.map((p, i) => `
        <li class="${i === 0 ? 'top' : ''}" style="--d:${0.3 + i * 0.26}s"><span class="rk">${i + 1}</span><span class="nm">${esc(p.name)}</span><span class="tm">${fmtSec(p.ms)}<small>秒</small></span></li>`).join('')}
      </ol>` : '<div class="panel msg"><h2>正解者なし！</h2></div>'}
    </section>`;
  },
  ranking() {
    const list = (st.standings || []).slice(0, 10);
    return `<section class="board">
      <h2 class="board-title">中間発表 <small>${st.q + 1}問終了時点</small></h2>
      <ol class="rank-list">${list.map((p, i) => `
        <li class="${p.rank === 1 ? 'top' : ''}" style="--d:${0.3 + i * 0.26}s"><span class="rk">${p.rank}</span><span class="nm">${esc(p.name)}</span><span class="pt">${p.pts}<small>問正解</small></span><span class="tm">${fmtSec(p.time)}<small>秒</small></span></li>`).join('')}
      </ol>
    </section>`;
  },
  final() {
    const s = st.standings || [];
    const step = st.step || 0;
    const card = (p, place, show, cls = '') => p ? `
      <div class="podium p${place} ${show ? 'show' : ''} ${cls}">
        <div class="place">${p.rank}位</div>
        <div class="pname">${esc(p.name)}</div>
        <div class="pinfo">${p.pts}問正解 ・ ${fmtSec(p.time)}秒</div>
      </div>` : `<div class="podium p${place}"></div>`;
    const rest = s.slice(3, 10);
    return `<section class="final">
      <h2 class="board-title">${step >= 3 ? '優勝は…' : '最終結果発表'}</h2>
      <div class="podiums">
        ${card(s[1], 2, step >= 2)}
        ${card(s[0], 1, step >= 3, 'winner')}
        ${card(s[2], 3, step >= 1)}
      </div>
      ${rest.length ? `<ol class="rest">${rest.map(p => `<li><span class="rk">${p.rank}位</span>${esc(p.name)} <small>${p.pts}問・${fmtSec(p.time)}秒</small></li>`).join('')}</ol>` : ''}
    </section>`;
  },
};
views.closed = views.question;

function render() {
  const ph = st.phase || 'lobby';
  document.body.dataset.phase = ph;
  renderHud();
  // 同じ場面の再描画はしない（アニメーションをやり直さないため）
  const key = `${ph}:${st.q}:${st.step ?? ''}`;
  if (key !== shownSeq) {
    shownSeq = key;
    $('#stage').innerHTML = views[ph]();
    if (ph === 'lobby') { drawQr(); renderChips(); }
  }
  renderControls();
  ensureTimers();
}

function drawQr() {
  const box = $('#qr');
  if (!box) return;
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(joinUrl());
    qr.make();
    box.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  } catch {
    box.innerHTML = `<div class="noqr">参加コード<br><b>${esc(room)}</b></div>`;
  }
}

function renderChips() {
  const box = $('#chips');
  if (!box) return;
  const list = Object.values(players).sort((a, b) => (a.joined || 0) - (b.joined || 0));
  box.innerHTML = list.length
    ? list.map(p => `<span class="chip">${esc(p.name)}</span>`).join('')
    : '<p class="wait">エントリーを待っています…</p>';
}

function renderControls() {
  const ph = st.phase || 'lobby';
  const q = st.q || 0;
  let label = {
    lobby: 'クイズ開始 ▶', intro: '問題を出す ▶', question: '締め切る ■', closed: '正解発表 ▶', reveal: '早押しランキング ▶', ranking: '次の問題 ▶',
  }[ph];
  if (ph === 'fastest') label = q + 1 >= total() ? '最終結果発表 ▶' : (q + 1) % MID_EVERY === 0 ? '中間発表 ▶' : '次の問題 ▶';
  if (ph === 'final') label = ['3位の発表 ▶', '2位の発表 ▶', '優勝者の発表 ▶', 'おしまい'][st.step || 0];
  const b = $('#next');
  b.textContent = label;
  b.disabled = ph === 'final' && (st.step || 0) >= 3;
  $('#dur').value = String(st.duration || 10);
}

function syncTitleInput() {
  const i = $('#title');
  if (document.activeElement !== i) i.value = meta.title || DEFAULT_TITLE;
}

// ---------- 操作 ----------
$('#next').addEventListener('click', () => next());
document.addEventListener('keydown', e => {
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
  if (e.code === 'Space' || e.code === 'Enter' || e.code === 'ArrowRight') { e.preventDefault(); next(); }
});
$('#title').addEventListener('change', e => {
  const v = e.target.value.trim().slice(0, 24) || DEFAULT_TITLE;
  db.update(`${base()}/meta`, { title: v });
});
$('#dur').addEventListener('change', e => setState({ duration: Number(e.target.value) }));
$('#reset').addEventListener('click', async () => {
  if (!confirm('新しい大会を始めます。いまの参加者と点数はリセットされます（参加コードとQRはそのまま）。よろしいですか？')) return;
  clearTimeout(autoTimer);
  const keep = { title: meta.title, duration: st.duration, seq: st.seq };
  await db.remove(`rooms/${room}`);
  shownSeq = null; prevN = null;
  await initRoom(keep);
});
$('#mute').addEventListener('click', e => {
  S.setMuted(!S.isMuted());
  e.target.textContent = S.isMuted() ? '🔇 音なし' : '🔊 音あり';
  if (!S.isMuted() && st.phase === 'question') S.thinkStart();
});
$('#stage').addEventListener('click', async e => {
  if (e.target.classList.contains('print-btn')) {
    e.target.href = `print.html?room=${room}&t=${encodeURIComponent(meta.title || DEFAULT_TITLE)}`;
    return;
  }
  if (e.target.id !== 'share') return;
  const url = joinUrl();
  const text = `「${meta.title || DEFAULT_TITLE}」に参加してね！ 参加コード ${room}`;
  try {
    if (navigator.share) await navigator.share({ title: meta.title || DEFAULT_TITLE, text, url });
    else { await navigator.clipboard.writeText(`${text}
${url}`); e.target.textContent = 'コピーしました！'; }
  } catch {}
});
$('#start').addEventListener('click', () => {
  keepAwake();
  S.unlock();
  $('#startOverlay').remove();
  if (st.phase === 'lobby') S.fanfare();
  if (st.phase === 'question') S.thinkStart();
});

init();
