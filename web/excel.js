'use strict';
/* Loaded on demand (excel.js is a separate file so the cashier screen starts fast). */
const XLSX = require('xlsx');
window.__xlsx = {
  async parse(file) {
    const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    return XLSX.utils.sheet_to_json(ws, { defval: '', raw: true });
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
