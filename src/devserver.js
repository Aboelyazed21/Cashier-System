'use strict';
/* Local dev server: same handlers, same SQLite file, so the UI can be opened in a browser
   (used for screenshots). The desktop app itself runs through Electron IPC. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { open } = require('./db');
const { build } = require('./handlers');

const PORT = Number(process.env.PORT || 4173);
const dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'pos.db');
fs.mkdirSync(path.dirname(dbFile), { recursive: true });
const db = open(dbFile);
const imagesDir = path.join(path.dirname(dbFile), 'images');
fs.mkdirSync(imagesDir, { recursive: true });
const dispatch = build(db, { imagesDir });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };

http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      try {
        const { channel, payload } = JSON.parse(body || '{}');
        const out = await dispatch(channel, payload);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(out === undefined ? null : out));
      } catch (e) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
    });
    return;
  }
  const url = req.url.split('?')[0];
  if (url === '/api/paths') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ imagesDir, imageBase: '/images' }));
    return;
  }
  if (url.startsWith('/images/')) {
    const f = path.join(imagesDir, url.replace('/images/', ''));
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'image/png' });
      res.end(data);
    });
    return;
  }
  const file = path.join(__dirname, '..', 'renderer', url === '/' ? 'index.html' : decodeURIComponent(url));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, () => console.log('dev server on http://localhost:' + PORT));
