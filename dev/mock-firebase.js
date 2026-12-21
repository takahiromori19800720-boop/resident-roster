/* ============================================================
   dev/mock-firebase.js — 本番 Firebase に接続しないローカル開発用モック
   ============================================================
   app.js が使っている Firebase compat API だけを最小限に模倣します。
     firebase.initializeApp / firebase.auth().signInAnonymously
     firebase.firestore().collection(name).get / .onSnapshot / .doc(id).set|update|delete|get
     firebase.firestore().batch()
     firebase.firestore.FieldValue.delete()
   データはブラウザの localStorage（キー rr_dev_store）に保存されるので、
   リロードしても残ります。消したいときは画面右下の「DEV リセット」ボタン、
   または DevTools で localStorage.removeItem('rr_dev_store') を実行してください。
   ============================================================ */
(function () {
  const KEY = 'rr_dev_store';
  const DEL = { __fv: 'delete' };                       // FieldValue.delete() の目印
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  const store = load();
  const listeners = {};                                  // { collectionName: Set<cb> }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) { console.warn('[mock] save failed', e); } };
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const col = (name) => (store[name] = store[name] || {});
  const notify = (name) => (listeners[name] || new Set()).forEach(cb => { try { cb(snapshot(name)); } catch (e) { console.error(e); } });

  // Firestore の set({merge:true}) と同じく、ネストしたマップを再帰的にマージ。DEL は削除。
  const deepMerge = (dst, src) => {
    for (const k of Object.keys(src)) {
      const v = src[k];
      if (v && typeof v === 'object' && v.__fv === 'delete') { delete dst[k]; continue; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (!dst[k] || typeof dst[k] !== 'object' || Array.isArray(dst[k])) dst[k] = {};
        deepMerge(dst[k], v);
      } else dst[k] = v;
    }
    return dst;
  };
  // update() はトップレベルのフィールドを置き換え（ネストはマージしない）。DEL は削除。
  const applyUpdate = (dst, src) => {
    for (const k of Object.keys(src)) {
      const v = src[k];
      if (v && typeof v === 'object' && v.__fv === 'delete') delete dst[k];
      else dst[k] = clone(v);
    }
  };

  const docSnap = (name, id) => ({ id, exists: id in col(name), metadata: { fromCache: false }, data: () => (id in col(name) ? clone(col(name)[id]) : undefined) });
  const snapshot = (name) => {
    const ids = Object.keys(col(name));
    return { empty: ids.length === 0, size: ids.length, metadata: { fromCache: false }, docs: ids.map(id => docSnap(name, id)), forEach: (cb) => ids.forEach(id => cb(docSnap(name, id))) };
  };

  const docRef = (name, id) => ({
    id, _name: name,
    async get() { return docSnap(name, id); },
    async set(data, opts) {
      const c = col(name);
      if (opts && opts.merge) c[id] = deepMerge(c[id] || {}, clone(data));
      else c[id] = deepMerge({}, clone(data));
      save(); notify(name);
    },
    async update(data) {
      const c = col(name);
      if (!(id in c)) throw new Error(`[mock] No document to update: ${name}/${id}`);
      applyUpdate(c[id], data); save(); notify(name);
    },
    async delete() { delete col(name)[id]; save(); notify(name); },
  });

  const collection = (name) => ({
    _name: name,
    doc: (id) => docRef(name, id || ('d' + Math.random().toString(36).slice(2, 10))),
    async get() { return snapshot(name); },
    onSnapshot(cb, errCb) {
      (listeners[name] = listeners[name] || new Set()).add(cb);
      setTimeout(() => cb(snapshot(name)), 0);
      return () => listeners[name].delete(cb);
    },
  });

  const batch = () => {
    const ops = [];
    return {
      set: (ref, data, opts) => { ops.push(() => ref.set(data, opts)); },
      update: (ref, data) => { ops.push(() => ref.update(data)); },
      delete: (ref) => { ops.push(() => ref.delete()); },
      async commit() { for (const op of ops) await op(); },
    };
  };

  const db = { collection, batch };
  const firestore = () => db;
  firestore.FieldValue = { delete: () => clone(DEL), serverTimestamp: () => Date.now() };

  window.firebase = {
    initializeApp() { console.info('[mock-firebase] 本番 Firebase には接続していません（localStorage に保存）'); },
    firestore,
    auth: () => ({ signInAnonymously: async () => ({ user: { uid: 'dev-anon', isAnonymous: true } }), currentUser: { uid: 'dev-anon', isAnonymous: true } }),
  };
  window.__devStore = {
    dump: () => clone(store),
    reset: () => { localStorage.removeItem(KEY); localStorage.removeItem('rr_user'); location.reload(); },
  };

  // 右下の DEV バッジ
  window.addEventListener('DOMContentLoaded', () => {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;right:10px;bottom:10px;z-index:9999;background:#B3261E;color:#fff;font:12px/1.4 sans-serif;padding:6px 10px;border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,.25);display:flex;gap:8px;align-items:center;';
    el.innerHTML = '<b>DEV</b> ローカル（本番データに触れません）<button style="font:inherit;border:1px solid #fff;background:transparent;color:#fff;border-radius:4px;padding:1px 6px;cursor:pointer;">リセット</button>';
    el.querySelector('button').onclick = () => { if (confirm('ローカルのテストデータを消して最初から始めますか？')) window.__devStore.reset(); };
    document.body.appendChild(el);
  });
})();
