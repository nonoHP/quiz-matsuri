// データのやり取り。Firebase Realtime Database か、お試しモード（同じブラウザ内だけ）のどちらかで動く。
// どちらも同じ形（set / update / remove / get / listen）で使える。
import { firebaseConfig } from '../firebase-config.js';

export const isDemo = !firebaseConfig || !firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith('ここに');

export async function connect() {
  return isDemo ? demoBackend() : firebaseBackend();
}

async function firebaseBackend() {
  const V = '10.12.2';
  const appMod = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
  const dbMod = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-database.js`);
  const app = appMod.initializeApp(firebaseConfig);
  const db = dbMod.getDatabase(app);
  const r = p => dbMod.ref(db, p);
  return {
    set: (p, v) => dbMod.set(r(p), v),
    update: (p, o) => dbMod.update(r(p), o),
    remove: p => dbMod.remove(r(p)),
    get: async p => (await dbMod.get(r(p))).val(),
    listen: (p, cb) => dbMod.onValue(r(p), s => cb(s.val())),
  };
}

// お試しモード：各タブがデータの写しを持ち、変更の中身（どこを何に）を BroadcastChannel で別タブへ送る。
// localStorage は、あとから開いたタブが最初に読むためだけに使う
// （タブ間で localStorage の反映が遅れることがあるため、知らせには中身そのものを入れる）。
function demoBackend() {
  const KEY = 'quiz-matsuri-demo-db';
  const bc = new BroadcastChannel('quiz-matsuri-demo');
  let tree;
  try { tree = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { tree = {}; }
  const load = () => tree;
  const parts = p => p.split('/').filter(Boolean);
  const getAt = (t, p) => parts(p).reduce((o, k) => (o == null ? null : (o[k] ?? null)), t);
  const setAt = (t, p, v) => {
    const ks = parts(p);
    let o = t;
    for (let i = 0; i < ks.length - 1; i++) {
      if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {};
      o = o[ks[i]];
    }
    const last = ks[ks.length - 1];
    if (v === null || v === undefined) delete o[last];
    else o[last] = JSON.parse(JSON.stringify(v));
  };
  const listeners = new Set();
  const notify = () => {
    const t = load();
    for (const l of listeners) {
      const j = JSON.stringify(getAt(t, l.p));
      if (j !== l.last) { l.last = j; l.cb(JSON.parse(j)); }
    }
  };
  const apply = ops => {
    for (const [p, v] of ops) setAt(tree, p, v);
    localStorage.setItem(KEY, JSON.stringify(tree));
    notify();
  };
  bc.onmessage = e => apply(e.data);
  const commit = ops => {
    apply(ops);
    bc.postMessage(ops);
    return Promise.resolve();
  };
  return {
    set: (p, v) => commit([[p, v ?? null]]),
    update: (p, o) => commit(Object.keys(o).map(k => [`${p}/${k}`, o[k] ?? null])),
    remove: p => commit([[p, null]]),
    get: async p => getAt(load(), p),
    listen: (p, cb) => {
      const l = { p, cb, last: undefined };
      listeners.add(l);
      setTimeout(() => { const v = getAt(load(), p); l.last = JSON.stringify(v); cb(v); }, 0);
      return () => listeners.delete(l);
    },
  };
}
