'use strict';
/* Loaded on demand (excel.js is a separate file so the cashier screen starts fast). */
const XLSX = require('xlsx');
window.__xlsx = {
  async parse(file) {
    const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(ws, { defval: '', raw: true });
  },
  /* A whole workbook at once: right-to-left, one sheet per table, numbers written as numbers and dates
     written as real Excel dates (so they sort and sum), with a filter row on top of every sheet. */
  downloadBook(filename, sheets) {
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    for (const s of sheets) {
      const rows = Array.isArray(s.rows) ? s.rows : [];
      const header = s.header || (rows[0] ? Object.keys(rows[0]) : []);
      const ws = rows.length ? XLSX.utils.json_to_sheet(rows, { header }) : XLSX.utils.aoa_to_sheet([header]);
      if (s.widths) ws['!cols'] = s.widths.map((w) => ({ wch: w }));
      if (rows.length && header.length) {
        ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: header.length - 1 } }) };
      }
      XLSX.utils.book_append_sheet(wb, ws, String(s.name).slice(0, 31));
    }
    XLSX.writeFile(wb, filename, { bookType: 'xlsx', cellDates: true });
    return sheets.map((s) => ({ name: s.name, rows: (s.rows || []).length }));
  },
  download(filename, sheets) {
    const wb = XLSX.utils.book_new();
    if (!wb.Workbook) wb.Workbook = {};
    wb.Workbook.Views = [{ RTL: true }];
    for (const s of sheets) {
      const ws = XLSX.utils.json_to_sheet(s.rows, s.header ? { header: s.header } : undefined);
      if (s.widths) ws['!cols'] = s.widths.map((w) => ({ wch: w }));
      XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
    }
    XLSX.writeFile(wb, filename);
  },
};
