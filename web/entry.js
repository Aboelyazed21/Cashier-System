'use strict';
/* Local-only runtime: SQLite (WASM) in the browser, saved to IndexedDB. No server, no network. */
window.process = window.process || { cwd: () => '/', env: {}, platform: 'browser' };
const state = require('./state');
const idb = require('./idb');
const B = require('../src/backup-json');
const BC = require('../src/backup-crypto');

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
  /* the same handle the services use (prepare/all/run/transaction), for the backup code that reads
     whole tables; state.db stays the raw sql.js database for export() */
  state.handle = db;
  if (!state.initial) await persist(); // first run: save the seeded database right away
  try { await autoSnapshot('startup', false); } catch (e) { console.warn('auto backup', e); }
  try { if (navigator.storage && navigator.storage.persist) window.__persisted = await navigator.storage.persist(); } catch (e) { /* ignore */ }
}

async function persist() {
  const bytes = state.db.export();
  state.db.exec('PRAGMA foreign_keys = ON'); // sql.js resets pragmas on export
  await idb.put('sqlite', bytes);
  state.dirty = false;
}

/* ---------- automatic backup ----------
   Runs while the app is open: at start-up when the last automatic copy is older than ~20 hours,
   and every time a shift is closed. Keeps the last 7 copies inside the browser, and also writes a
   file into a folder the manager chose (Chrome / Edge). It cannot run while the browser is closed. */
const AUTO_KEEP = 7; const FOLDER_KEEP = 14;
const pad = (n) => String(n).padStart(2, '0');
const nameStamp = (d) => d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
async function dirHandle() { try { return window.__mockDir || await idb.get('backup_dir'); } catch (e) { return null; } }
async function writeToFolder(bytes, fname) {
  const h = await dirHandle();
  if (!h) return { folder: false };
  let perm = 'prompt';
  try { perm = await h.queryPermission({ mode: 'readwrite' }); } catch (e) { /* ignore */ }
  if (perm !== 'granted') { window.__needDirPerm = true; return { folder: true, written: false }; }
  const fh = await h.getFileHandle(fname, { create: true });
  const w = await fh.createWritable(); await w.write(bytes); await w.close();
  const mine = []; for await (const [n] of h.entries()) if (/^minibra-auto-.*\.sqlite$/.test(n)) mine.push(n);
  mine.sort(); while (mine.length > FOLDER_KEEP) { try { await h.removeEntry(mine.shift()); } catch (e) { break; } }
  window.__needDirPerm = false;
  return { folder: true, written: true };
}
async function autoSnapshot(reason, force) {
  const last = Number(localStorage.getItem('last_auto_ts') || 0);
  if (!force && Date.now() - last < 20 * 3600e3) return null;
  const bytes = state.db.export(); state.db.exec('PRAGMA foreign_keys = ON');
  const d = new Date();
  const key = 'auto_' + nameStamp(d);
  await idb.put(key, { at: d.toISOString(), reason, bytes });
  const keys = (JSON.parse(localStorage.getItem('auto_keys') || '[]')).filter((k) => k !== key).concat(key);
  while (keys.length > AUTO_KEEP) { await idb.del(keys.shift()); }
  localStorage.setItem('auto_keys', JSON.stringify(keys));
  localStorage.setItem('last_auto_ts', String(Date.now()));
  localStorage.setItem('last_auto_at', d.toISOString());
  let folder = { folder: false };
  try { folder = await writeToFolder(bytes, 'minibra-auto-' + nameStamp(d) + '.sqlite'); } catch (e) { folder = { folder: true, written: false, error: e.message }; }
  let drive = { drive: false };
  if (localStorage.getItem('gdrive_auto_backup') === '1') {
    try {
      const r = await window.webBackup.driveUploadBytes(bytes, reason);
      drive = { drive: true, driveUploaded: !!(r && r.ok), driveError: r && !r.ok ? r.error : null };
      if (r && r.ok) localStorage.setItem('gdrive_last_auto_at', d.toISOString());
    } catch (e) { drive = { drive: true, driveUploaded: false, driveError: e && e.message ? e.message : String(e) }; }
  }
  return { key, ...folder, ...drive };
}
window.__autoSnapshot = autoSnapshot;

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
  if (channel === 'shifts.close' && out && out.ok) { try { await autoSnapshot('shift-close', true); } catch (e) { console.warn('auto backup', e); } }
  return out;
}

window.api = {
  invoke: (channel, payload) => { const p = queue.then(() => call(channel, payload)); queue = p.catch(() => {}); return p; },
  paths: async () => ({ imageBase: '' }),
  isDesktop: false,
  isWeb: true,
};

/* ---------- backup / restore ---------- */
/* One restore path for both the plain JSON file and the encrypted one: validate, keep the database
   that is being replaced, write inside a single transaction, and refuse to commit if the rows do not
   hold together. */
async function restoreDocument(doc, v) {
  const db = state.handle;
  const live = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map((r) => r.name);
  const cur = state.db.export(); state.db.exec('PRAGMA foreign_keys = ON');
  await idb.put('sqlite_before_import', cur);
  state.db.exec('PRAGMA foreign_keys = OFF');
  let failure = null;
  try {
    db.transaction(() => {
      for (const t of live) db.prepare('DELETE FROM "' + t + '"').run();
      for (const t of live) {
        const rows = doc.tables[t];
        if (!Array.isArray(rows) || !rows.length) continue;
        const cols = db.prepare('PRAGMA table_info("' + t + '")').all().map((c) => c.name);
        for (const row of rows) {
          const keys = Object.keys(row).filter((k) => cols.includes(k) && row[k] !== undefined);
          if (!keys.length) continue;
          db.prepare('INSERT INTO "' + t + '" (' + keys.map((k) => '"' + k + '"').join(',') + ') VALUES (' + keys.map(() => '?').join(',') + ')')
            .run(...keys.map((k) => row[k]));
        }
      }
      const bad = db.prepare('PRAGMA foreign_key_check').all();
      if (bad && bad.length) throw new Error('الملف فيه صفوف مش مربوطة ببعضها (' + bad.length + ')');
    })();
  } catch (e) { failure = e; }
  state.db.exec('PRAGMA foreign_keys = ON');
  if (failure) return { ok: false, code: 'restore_failed', error: 'الاستيراد اتمنع: ' + (failure.message || String(failure)) };
  state.dirty = true;
  await persist();
  return { ok: true, counts: v.counts, warning: v.warning };
}

/* file names carry the shop's own clock, not UTC: 08:56 in Cairo should not produce a 06:56 file */
const stamp = () => { const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()); };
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
  /* ---------- the portable backup: one JSON file with every table in it ----------
     The .sqlite file above is the database itself. This one is the same data written out as text, so
     it can be read, mailed or carried to another device and imported back into an empty install. */
  async exportJson() {
    await ready;
    const names = state.handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const tables = {};
    for (const n of names) tables[n] = state.handle.prepare('SELECT * FROM "' + n + '"').all();
    const doc = B.buildDocument(tables, { appVersion: B.appVersion(), exportedAt: new Date().toISOString() });
    const text = JSON.stringify(doc, null, 2);
    const name = 'minibra-backup-' + stamp() + '.json';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    localStorage.setItem('last_backup_at', new Date().toISOString());
    return { ok: true, name, bytes: text.length, counts: doc.counts };
  },
  /* Restores in place, inside one transaction: the old database is kept once as sqlite_before_import,
     and if anything fails the transaction rolls back and the shop's data is left exactly as it was. */
  async importJson(file) {
    await ready;
    let text;
    try { text = await file.text(); } catch (e) { return { ok: false, error: 'الملف مش مقروء' }; }
    const v = B.parseJsonText(text, { appVersion: B.appVersion() });
    if (!v.ok) return v;
    return restoreDocument(JSON.parse(text), v);
  },
  /* ---------- the passphrase-protected copy: same document, encrypted with AES-GCM ---------- */
  async exportEncrypted(passphrase) {
    await ready;
    const names = state.handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const tables = {};
    for (const n of names) tables[n] = state.handle.prepare('SELECT * FROM "' + n + '"').all();
    const doc = B.buildDocument(tables, { appVersion: B.appVersion(), exportedAt: new Date().toISOString() });
    const enc = await BC.encryptText(JSON.stringify(doc, null, 2), passphrase);
    if (!enc.ok) return enc;
    const text = JSON.stringify(enc.envelope, null, 2);
    const name = 'minibra-backup-' + stamp() + '.enc';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    localStorage.setItem('last_backup_at', new Date().toISOString());
    return { ok: true, name, bytes: text.length, counts: doc.counts };
  },
  async importEncrypted(file, passphrase) {
    await ready;
    let text;
    try { text = await file.text(); } catch (e) { return { ok: false, error: 'الملف مش مقروء' }; }
    let envelope;
    try { envelope = JSON.parse(text); } catch (e) { return { ok: false, code: 'bad_json', error: 'الملف مش ملف نسخة مشفرة' }; }
    const dec = await BC.decryptText(envelope, passphrase);
    if (!dec.ok) return dec;
    const v = B.parseJsonText(dec.text, { appVersion: B.appVersion() });
    if (!v.ok) return v;
    let doc;
    try { doc = JSON.parse(dec.text); } catch (e) { return { ok: false, error: 'الملف جوّاه مش نسخة صالحة' }; }
    return restoreDocument(doc, v);
  },

  async listAuto() {
    const keys = JSON.parse(localStorage.getItem('auto_keys') || '[]');
    const out = [];
    for (const k of keys) { const v = await idb.get(k); if (v) out.push({ key: k, at: v.at, reason: v.reason, size: v.bytes.length }); }
    return out.reverse();
  },
  async restoreAuto(key) {
    const v = await idb.get(key);
    if (!v) return { ok: false, error: 'النسخة مش موجودة' };
    const cur = state.db.export(); state.db.exec('PRAGMA foreign_keys = ON');
    await idb.put('sqlite_before_import', cur);
    await idb.put('sqlite', v.bytes);
    return { ok: true };
  },
  async chooseFolder() {
    if (!window.showDirectoryPicker) return { ok: false, error: 'المتصفح ده مش بيدعم اختيار مجلد (استخدم Chrome أو Edge على الكمبيوتر)' };
    try {
      const h = await window.showDirectoryPicker({ mode: 'readwrite' });
      await idb.put('backup_dir', h);
      localStorage.setItem('backup_dir_name', h.name);
      const r = await autoSnapshot('folder-chosen', true);
      return { ok: true, name: h.name, wrote: !!(r && r.written) };
    } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'اتلغى' : e.message }; }
  },
  async allowFolder() {
    const h = await dirHandle(); if (!h) return { ok: false };
    const p = await h.requestPermission({ mode: 'readwrite' });
    if (p === 'granted') { await autoSnapshot('folder-allowed', true); return { ok: true }; }
    return { ok: false, error: 'المتصفح رفض الإذن' };
  },
  async info() {
    let est = null; try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch (e) { /* ignore */ }
    let persisted = null; try { persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null; } catch (e) { /* ignore */ }
    return { lastBackup: localStorage.getItem('last_backup_at'), lastAuto: localStorage.getItem('last_auto_at'), folder: localStorage.getItem('backup_dir_name'), needPerm: !!window.__needDirPerm, canFolder: !!window.showDirectoryPicker, persisted, usage: est && est.usage, quota: est && est.quota, driveClientId: localStorage.getItem('gdrive_client_id') || '', driveEmail: localStorage.getItem('gdrive_email') || '', driveLast: localStorage.getItem('gdrive_last_backup_at') || '', driveAuto: localStorage.getItem('gdrive_auto_backup') === '1', driveLastAuto: localStorage.getItem('gdrive_last_auto_at') || '' };
  },

  /* ---------- Google Drive backup (manual connect/upload/restore) ---------- */
  _driveToken: null,
  _driveTokenExp: 0,
  _loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.oauth2) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.defer = true;
      s.onload = () => resolve(); s.onerror = () => reject(new Error('تعذر تحميل Google Sign-In')); document.head.appendChild(s);
    });
  },
  saveDriveClientId(id) { localStorage.setItem('gdrive_client_id', String(id || '').trim()); return { ok: true }; },
  setDriveAuto(v) { localStorage.setItem('gdrive_auto_backup', v ? '1' : '0'); return { ok: true }; },
  async driveConnect(interactive = true) {
    const clientId = (localStorage.getItem('gdrive_client_id') || '').trim();
    if (!clientId) return { ok: false, error: 'ضع Google OAuth Client ID أولاً' };
    await this._loadGis();
    const token = await new Promise((resolve, reject) => {
      try {
        const tc = window.google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: 'https://www.googleapis.com/auth/drive.file',
          callback: (resp) => { if (resp && resp.access_token) resolve(resp); else reject(new Error((resp && resp.error_description) || 'فشل ربط Google Drive')); },
        });
        tc.requestAccessToken({ prompt: interactive ? 'consent' : '' });
      } catch (e) { reject(e); }
    });
    this._driveToken = token.access_token;
    this._driveTokenExp = Date.now() + ((Number(token.expires_in || 3600) - 60) * 1000);
    try {
      const me = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + this._driveToken } }).then(r=>r.json());
      if (me && me.email) localStorage.setItem('gdrive_email', me.email);
    } catch (e) {}
    return { ok: true };
  },
  async _driveAuth() {
    if (this._driveToken && Date.now() < this._driveTokenExp) return this._driveToken;
    const r = await this.driveConnect(false);
    if (!r.ok) throw new Error(r.error || 'فشل الاتصال بـ Google Drive');
    return this._driveToken;
  },
  async driveUploadBytes(bytes, reason = 'manual') {
    const token = await this._driveAuth();
    const name = 'minibra-backup-' + stamp() + '.sqlite';
    const meta = { name, mimeType: 'application/x-sqlite3', description: 'Minibra POS backup (' + reason + ')' };
    const body = new FormData();
    body.append('metadata', new Blob([JSON.stringify(meta)], { type: 'application/json' }));
    body.append('file', new Blob([bytes], { type: 'application/x-sqlite3' }));
    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,createdTime,size', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: (data && data.error && data.error.message) || 'فشل رفع النسخة على Google Drive' };
    localStorage.setItem('gdrive_last_backup_at', new Date().toISOString());
    localStorage.setItem('gdrive_last_file_id', data.id || '');
    return { ok: true, file: data };
  },
  async driveUpload() {
    await ready;
    const bytes = state.db.export(); state.db.exec('PRAGMA foreign_keys = ON');
    return await this.driveUploadBytes(bytes, 'manual');
  },
  async driveList() {
    const token = await this._driveAuth();
    const q = encodeURIComponent("name contains 'minibra-backup-' and trashed=false");
    const res = await fetch('https://www.googleapis.com/drive/v3/files?q=' + q + '&orderBy=createdTime desc&fields=files(id,name,createdTime,size)&pageSize=20', { headers: { Authorization: 'Bearer ' + token } });
    const data = await res.json();
    if (!res.ok) return { ok: false, error: (data && data.error && data.error.message) || 'تعذر قراءة ملفات Google Drive' };
    return { ok: true, files: data.files || [] };
  },
  async driveRestore(fileId) {
    const token = await this._driveAuth();
    const res = await fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media', { headers: { Authorization: 'Bearer ' + token } });
    if (!res.ok) {
      let msg = 'تعذر تنزيل النسخة من Google Drive';
      try { const j = await res.json(); msg = (j && j.error && j.error.message) || msg; } catch (e) {}
      return { ok: false, error: msg };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    let test;
    try {
      test = new state.SQL.Database(bytes);
      const ic = test.exec('PRAGMA integrity_check')[0].values[0][0];
      if (ic !== 'ok') throw new Error('bad');
      for (const t of ['users', 'products', 'invoices', 'settings']) test.exec('SELECT 1 FROM ' + t + ' LIMIT 1');
    } catch (e) {
      return { ok: false, error: 'الملف على Drive ليس نسخة احتياطية صالحة' };
    } finally { if (test) test.close(); }
    const cur = state.db.export(); state.db.exec('PRAGMA foreign_keys = ON');
    await idb.put('sqlite_before_import', cur);
    await idb.put('sqlite', bytes);
    return { ok: true };
  },
};
ready = boot();
ready.catch((e) => { window.__bootError = e; console.error(e); });

/* ---------- Excel (library loads only when first used) ---------- */
let xlP = null;
const xl = () => xlP || (xlP = new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'excel.js'; s.onload = () => res(window.__xlsx); s.onerror = () => rej(new Error('تعذر تحميل مكتبة Excel')); document.head.appendChild(s); }));
window.webExcel = { parse: async (f) => (await xl()).parse(f), download: async (n, s) => (await xl()).download(n, s) };
