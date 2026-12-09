'use strict';
/* better-sqlite3 look-alike on top of sql.js (SQLite compiled to WASM), so the desktop service
   code runs unchanged in the browser. The whole database lives in memory and is saved to
   IndexedDB after every write (see persist.js). */
const state = require('../state');

class Database {
  constructor() {
    this.d = state.openDb();
    this.depth = 0;
  }
  pragma(s) { if (/journal_mode/i.test(s)) return; try { this.d.exec('PRAGMA ' + s); } catch (e) { /* ignore */ } }
  exec(sql) { this.d.exec(sql); if (!/^\s*(select|pragma)/i.test(sql)) state.dirty = true; }
  prepare(sql) {
    const db = this;
    const bindArgs = (args) => {
      if (args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) && !(args[0] instanceof Uint8Array)) {
        const o = {};
        for (const m of sql.matchAll(/([@$])([A-Za-z_]\w*)/g)) { const v = args[0][m[2]]; o[m[0]] = v === undefined ? null : v; }
        return o;
      }
      return args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
    };
    const withStmt = (args, fn) => {
      const st = db.d.prepare(sql);
      try { const b = bindArgs(args); if (Array.isArray(b) ? b.length : Object.keys(b).length) st.bind(b); return fn(st); }
      finally { st.free(); }
    };
    return {
      get: (...a) => withStmt(a, (st) => (st.step() ? st.getAsObject() : undefined)),
      all: (...a) => withStmt(a, (st) => { const rows = []; while (st.step()) rows.push(st.getAsObject()); return rows; }),
      run: (...a) => withStmt(a, (st) => {
        st.step();
        const changes = db.d.getRowsModified();
        state.dirty = true;
        let lastInsertRowid;
        if (/^\s*insert/i.test(sql)) { const r = db.d.exec('SELECT last_insert_rowid()'); lastInsertRowid = r[0].values[0][0]; }
        return { changes, lastInsertRowid };
      }),
    };
  }
  transaction(fn) {
    return (...args) => {
      if (this.depth > 0) return fn(...args);
      this.d.exec('BEGIN');
      this.depth++;
      try { const r = fn(...args); this.d.exec('COMMIT'); return r; }
      catch (e) { try { this.d.exec('ROLLBACK'); } catch (_) { /* ignore */ } throw e; }
      finally { this.depth--; }
    };
  }
}
module.exports = Database;
