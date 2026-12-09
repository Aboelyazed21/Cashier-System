'use strict';
/* Local-only runtime: SQLite (WASM) in the browser, saved to IndexedDB. No server, no network. */
window.process = window.process || { cwd: () => '/', env: {}, platform: 'browser' };
const state = require('./state');
const idb = require('./idb');

let ready = null;
let dispatch = null;
let queue = Promise.resolve();

async function boot() {
  const initSqlJs = require('sql.js/dist/sql-wasm-browser.js');
  state.SQL = await initSqlJs({ locateFile: () => 'sql-wasm.wasm' });
  state.initial = await idb.get('sqlite');
  const { open } = require('../src/db');
  const db = open('local');
  state.dirty = false;
  db.pragma('foreign_keys = ON');
  const { build } = require('../src/handlers');
  dispatch = build(db, {});
  if (!state.initial) await persist(); // first run: save the seeded database right away
  try { if (navigator.storage && navigator.storage.persist) window.__persisted = await navigator.storage.persist(); } catch (e) { /* ignore */ }
}

async function persist() {
  const bytes = state.db.export();
  state.db.exec('PRAGMA foreign_keys = ON'); // sql.js resets pragmas on export
  await idb.put('sqlite', bytes);
  state.dirty = false;
}

const IMG_MAX = 1.5 * 1024 * 1024;

async function call(channel, payload) {
  await ready;
  if (channel === 'images.save') {
    // photos are stored inside the database as data URLs
    const u = String((payload && payload.dataUrl) || '');
    if (!/^data:image\/(png|jpe?g|webp|gif);base64,/.test(u)) return { ok: false, error: 'الملف لازم يكون صورة PNG أو JPG أو WEBP' };
    if (u.length > IMG_MAX * 1.37) return { ok: false, error: 'الصورة كبيرة، استخدم صورة أصغر من ١.٥ ميجا' };
    return { ok: true, image: u };
  }
  if (channel === 'images.remove') return { ok: true };
  const out = await dispatch(channel, payload);
  if (state.dirty) await persist();
  return out;
}

window.api = {
  invoke: (channel, payload) => { const p = queue.then(() => call(channel, payload)); queue = p.catch(() => {}); return p; },
  paths: async () => ({ imageBase: '' }),
  isDesktop: false,
  isWeb: true,
};

/* ---------- backup / restore ---------- */
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/^(\d{8})/, '$1-');
window.webBackup = {
  async export() {
    await ready;
    const bytes = state.db.export(); state.db.exec('PRAGMA foreign_keys = ON');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/x-sqlite3' }));
    a.download = 'minibra-backup-' + stamp() + '.sqlite';
    document.body.appendChild(a); a.click(); a.remove();
    localStorage.setItem('last_backup_at', new Date().toISOString());
    return { ok: true, bytes: bytes.length };
  },
  async import(file) {
    await ready;
    const bytes = new Uint8Array(await file.arrayBuffer());
    let test;
    try {
      test = new state.SQL.Database(bytes);
      const ic = test.exec('PRAGMA integrity_check')[0].values[0][0];
      if (ic !== 'ok') throw new Error('الملف تالف');
      for (const t of ['users', 'products', 'invoices', 'settings']) test.exec('SELECT 1 FROM ' + t + ' LIMIT 1');
    } catch (e) {
      return { ok: false, error: 'الملف ده مش نسخة احتياطية صالحة من البرنامج' };
    } finally { if (test) test.close(); }
    const cur = state.db.export(); state.db.exec('PRAGMA foreign_keys = ON');
    await idb.put('sqlite_before_import', cur);   // the replaced database is kept once, just in case
    await idb.put('sqlite', bytes);
    return { ok: true };
  },
  async info() {
    let est = null; try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch (e) { /* ignore */ }
    let persisted = null; try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { /* ignore */ }
    return { lastBackup: localStorage.getItem('last_backup_at'), persisted, usage: est && est.usage, quota: est && est.quota };
  },
};

ready = boot();
ready.catch((e) => { window.__bootError = e; console.error(e); });
