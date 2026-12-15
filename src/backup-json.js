'use strict';
/* FR-010 — the portable backup: the same data the .sqlite backup carries, written as one JSON file
   that can be read, kept and moved to another device or browser, then imported back.
   The .sqlite file stays the primary copy (it is the database itself); this one is the copy a person
   can open, mail or put on a flash drive without understanding what SQLite is.
   Everything here is pure: the browser glue reads rows out of the database and hands them over, and
   the tests drive the same functions. */

const FORMAT = 'minibra-pos-backup';
const FORMAT_VERSION = 1;
/* A file without these cannot produce a usable shop: no way in, and no shop settings. */
const REQUIRED_TABLES = ['users', 'products', 'invoices', 'settings'];
const MAX_BYTES = 128 * 1024 * 1024;

function appVersion() {
  try { return String(require('../package.json').version || '0.0.0'); } catch (e) { return '0.0.0'; }
}

/* "1.10.2" vs "1.9.0" compared number by number, not as text. */
function cmpVersions(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0; const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function buildDocument(tables, meta = {}) {
  const out = {};
  for (const name of Object.keys(tables || {}).sort()) {
    out[name] = Array.isArray(tables[name]) ? tables[name] : [];
  }
  const counts = {};
  for (const [name, rows] of Object.entries(out)) counts[name] = rows.length;
  return {
    format: FORMAT,
    format_version: FORMAT_VERSION,
    app: 'من الإبرة للصاروخ',
    app_version: meta.appVersion || appVersion(),
    exported_at: meta.exportedAt || new Date().toISOString(),
    counts,
    tables: out,
  };
}

/* The same bar the .sqlite import sets — the file has to be this program's, has to be whole, and has
   to carry the four tables the app cannot run without — plus a version gate, so a file written by a
   newer build is refused by name instead of half-imported. */
function validateDocument(doc, opts = {}) {
  const current = Number(opts.formatVersion || FORMAT_VERSION);
  const running = String(opts.appVersion || appVersion());
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, code: 'not_backup', error: 'الملف مش نسخة JSON من البرنامج' };
  }
  if (doc.format !== FORMAT) {
    return { ok: false, code: 'not_backup', error: 'الملف ده مش نسخة احتياطية من البرنامج' };
  }
  const fv = Number(doc.format_version);
  if (!Number.isInteger(fv) || fv < 1) {
    return { ok: false, code: 'bad_version', error: 'الملف مش مكتوب فيه إصدار صحيح' };
  }
  if (fv > current) {
    return { ok: false, code: 'newer', error: 'الملف ده من إصدار أحدث من البرنامج اللي عندك. حدّث البرنامج الأول وبعدين استورده.' };
  }
  if (!doc.tables || typeof doc.tables !== 'object' || Array.isArray(doc.tables)) {
    return { ok: false, code: 'no_tables', error: 'الملف مفيهوش بيانات' };
  }
  const missing = REQUIRED_TABLES.filter((t) => !Array.isArray(doc.tables[t]));
  if (missing.length) {
    return { ok: false, code: 'missing_tables', error: 'الملف ناقص جداول: ' + missing.join('، ') };
  }
  for (const [name, rows] of Object.entries(doc.tables)) {
    if (!Array.isArray(rows)) return { ok: false, code: 'bad_table', error: 'الجدول ' + name + ' مش قائمة صفوف' };
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        return { ok: false, code: 'bad_row', error: 'فيه صف مش صالح في ' + name };
      }
    }
  }
  if (!doc.tables.users.length) {
    return { ok: false, code: 'no_users', error: 'الملف مفيهوش أي مستخدم، ومش هتقدر تدخل بعده' };
  }
  if (!doc.tables.settings.length) {
    return { ok: false, code: 'no_settings', error: 'الملف مفيهوش إعدادات المحل' };
  }
  const counts = {};
  for (const [name, rows] of Object.entries(doc.tables)) counts[name] = rows.length;
  let warning = null;
  if (doc.app_version && cmpVersions(doc.app_version, running) > 0) {
    warning = 'الملف متعمل بإصدار أحدث من البرنامج (' + doc.app_version + ')، هيتم استيراد البيانات اللي البرنامج يعرفها.';
  }
  return { ok: true, counts, exportedAt: doc.exported_at || null, appVersion: doc.app_version || null, warning };
}

/* Reading the file the screen picked: size first, then JSON, then the checks above. */
function parseJsonText(text, opts = {}) {
  const size = typeof text === 'string' ? new TextEncoder().encode(text).length : 0;
  const max = Number(opts.maxBytes || MAX_BYTES);
  if (!size) return { ok: false, code: 'empty', error: 'اختار ملف النسخة الأول' };
  if (size > max) return { ok: false, code: 'too_big', error: 'الملف أكبر من الحد المسموح (' + Math.round(max / 1048576) + ' ميجا)' };
  let doc;
  try { doc = JSON.parse(text); } catch (e) {
    return { ok: false, code: 'bad_json', error: 'الملف مش JSON صالح' };
  }
  return validateDocument(doc, opts);
}

module.exports = {
  FORMAT, FORMAT_VERSION, REQUIRED_TABLES, MAX_BYTES,
  buildDocument, validateDocument, parseJsonText, cmpVersions, appVersion,
};
