// データのやり取り（PeerJS）。司会のスマホ（親機）がデータを持ち、参加者のスマホは参加コードで親機に直接つながる。
// 登録・ログインは不要。つなぐときの仲介だけ PeerJS の無料の公開サーバーを使う。
// どちらの側も同じ形（set / update / remove / get / listen）で使える。
const PREFIX = 'golden-quiz-matsuri-v1-';

// ---------- データの入れ物（共通） ----------
const parts = p => p.split('/').filter(Boolean);
const getAt = (t, p) => parts(p).reduce((o, k) => (o == null ? null : (o[k] ?? null)), t);
function setAt(t, p, v) {
  const ks = parts(p);
  let o = t;
  for (let i = 0; i < ks.length - 1; i++) {
    if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {};
    o = o[ks[i]];
  }
  const last = ks[ks.length - 1];
  if (v === null || v === undefined) delete o[last];
  else o[last] = JSON.parse(JSON.stringify(v));
}

function makeStore(initial, persist) {
  let tree = initial || {};
  const listeners = new Set();
  const notify = () => {
    for (const l of listeners) {
      const j = JSON.stringify(getAt(tree, l.p));
      if (j !== l.last) { l.last = j; l.cb(JSON.parse(j)); }
    }
  };
  return {
    get tree() { return tree; },
    replace(t) { tree = t || {}; persist?.(tree); notify(); },
    apply(ops) { for (const [p, v] of ops) setAt(tree, p, v); persist?.(tree); notify(); },
    listen(p, cb) {
      const l = { p, cb, last: undefined };
      listeners.add(l);
      setTimeout(() => { const v = getAt(tree, p); l.last = JSON.stringify(v); cb(v); }, 0);
      return () => listeners.delete(l);
    },
  };
}

function makeApi(store, send) {
  return {
    set: (p, v) => send([[p, v ?? null]]),
    update: (p, o) => send(Object.keys(o).map(k => [`${p}/${k}`, o[k] ?? null])),
    remove: p => send([[p, null]]),
    get: async p => getAt(store.tree, p),
    listen: (p, cb) => store.listen(p, cb),
  };
}

// 回答は参加者どうしで見えないようにする（親機だけが持つ）
const isPrivate = p => /\/answers(\/|$)/.test(p);
function publicTree(tree) {
  const t = JSON.parse(JSON.stringify(tree));
  for (const r of Object.values(t.rooms || {})) delete r.answers;
  return t;
}

function needPeer() {
  if (!window.Peer) throw new Error('通信の部品（PeerJS）を読み込めませんでした。電波のよい所で開き直してください。');
}

// ---------- 親機（司会） ----------
// 失敗したら e.type === 'unavailable-id'（その参加コードが使用中）などで reject
export function connectHost(room, { onStatus } = {}) {
  needPeer();
  const KEY = `quiz-matsuri-host-db-${room}`;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { saved = {}; }
  let saveTimer = null;
  const store = makeStore(saved, t => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(t)), 300);
  });
  const conns = new Set();
  const status = () => onStatus?.({ server: !peer.disconnected, phones: conns.size });

  const broadcast = (ops, except) => {
    const pub = ops.filter(([p]) => !isPrivate(p));
    if (!pub.length) return;
    for (const c of conns) if (c !== except && c.open) c.send({ t: 'ops', ops: pub });
  };
  // 参加者が書いてよいのは「自分のエントリー」と「自分の回答（1回だけ）」
  const base = `rooms/${room}`;
  const allowed = ([p, v]) => {
    if (new RegExp(`^${base}/players/[a-z0-9]{6,16}$`).test(p)) return v && typeof v.name === 'string' && v.name.length <= 20;
    if (new RegExp(`^${base}/answers/\\d{1,3}/[a-z0-9]{6,16}$`).test(p)) return v && typeof v.c === 'number' && typeof v.ms === 'number' && getAt(store.tree, p) == null;
    return false;
  };

  const peer = new window.Peer(PREFIX + room);
  return new Promise((resolve, reject) => {
    let opened = false;
    peer.on('open', () => {
      opened = true;
      status();
      resolve({ ...makeApi(store, ops => { store.apply(ops); broadcast(ops); return Promise.resolve(); }), phones: () => conns.size });
    });
    peer.on('error', e => {
      if (!opened) { peer.destroy(); reject(e); return; }
      status();
    });
    peer.on('disconnected', () => { status(); setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 1500); });
    peer.on('connection', c => {
      c.on('open', () => { conns.add(c); c.send({ t: 'snap', tree: publicTree(store.tree) }); status(); });
      c.on('data', m => {
        if (m?.t !== 'ops' || !Array.isArray(m.ops)) return;
        const ok = m.ops.filter(allowed);
        if (!ok.length) return;
        store.apply(ok);
        broadcast(ok, c);
      });
      const drop = () => { conns.delete(c); status(); };
      c.on('close', drop);
      c.on('error', drop);
    });
    // 司会が画面に戻ってきたら仲介サーバーにつなぎ直す
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && peer.disconnected && !peer.destroyed) peer.reconnect();
    });
  });
}

// ---------- 子機（参加者） ----------
// 親機からデータの写しを受け取れたら resolve。見つからなければ reject（message に理由）
export function connectClient(room, { onStatus, timeoutMs = 15000 } = {}) {
  needPeer();
  const store = makeStore({});
  const peer = new window.Peer();
  let conn = null, queue = [], retryTimer = null, gotSnap = false;
  let resolveFirst, rejectFirst;
  const first = new Promise((res, rej) => { resolveFirst = res; rejectFirst = rej; });

  const send = ops => {
    store.apply(ops);
    if (conn?.open) conn.send({ t: 'ops', ops }); else queue.push(ops);
    return Promise.resolve();
  };
  const api = makeApi(store, send);

  const retry = () => {
    if (retryTimer || peer.destroyed) return;
    onStatus?.('lost');
    retryTimer = setTimeout(() => { retryTimer = null; open(); }, 2000);
  };
  function open() {
    if (peer.destroyed) return;
    if (peer.disconnected) { peer.reconnect(); return; }
    try { conn?.close(); } catch {}
    const c = peer.connect(PREFIX + room, { reliable: true });
    conn = c;
    c.on('open', () => {
      onStatus?.('ok');
      for (const ops of queue) c.send({ t: 'ops', ops });
      queue = [];
    });
    c.on('data', m => {
      if (m?.t === 'snap') {
        store.replace(m.tree);
        if (!gotSnap) { gotSnap = true; resolveFirst(api); }
      } else if (m?.t === 'ops') store.apply(m.ops);
    });
    c.on('close', () => { if (conn === c) retry(); });
    c.on('error', () => { if (conn === c) retry(); });
  }
  peer.on('open', open);
  peer.on('error', e => {
    if (e.type === 'peer-unavailable') retry();     // 親機がまだ居ない・一時的に切れている
    else if (!gotSnap && ['network', 'server-error', 'socket-error', 'browser-incompatible'].includes(e.type)) retry();
  });
  peer.on('disconnected', () => setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 1500));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !conn?.open) open();
  });
  setTimeout(() => {
    if (!gotSnap) {
      peer.destroy();
      rejectFirst(new Error('大会が見つかりません。参加コードを確かめるか、司会のスマホで大会の画面が開いているか確かめてください。'));
    }
  }, timeoutMs);
  return first;
}

// 画面を消さない（対応していない端末では何もしない）
export async function keepAwake() {
  let lock = null;
  const req = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch {} };
  await req();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') req(); });
  return () => lock?.release?.();
}
