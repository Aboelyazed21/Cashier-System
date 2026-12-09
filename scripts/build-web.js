'use strict';
/* Static build: dist/ is plain files (HTML, JS, WASM, fonts, images). No server needed. */
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const esbuild = require('esbuild');
const root = path.join(__dirname, '..'); const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true }); fs.mkdirSync(dist, { recursive: true });
const shim = (n) => path.join(root, 'web', 'shims', n + '.js');

esbuild.buildSync({
  entryPoints: [path.join(root, 'web', 'entry.js')], bundle: true, minify: true, format: 'iife', platform: 'browser',
  outfile: path.join(dist, 'core.js'), target: 'es2020', loader: { '.sql': 'text' },
  alias: { 'better-sqlite3': shim('better-sqlite3'), fs: shim('fs'), path: shim('path'), crypto: shim('crypto') },
  define: { __dirname: '"/src"' }, logLevel: 'warning',
});
esbuild.buildSync({ entryPoints: [path.join(root, 'web', 'excel.js')], bundle: true, minify: true, format: 'iife', platform: 'browser', outfile: path.join(dist, 'excel.js'), target: 'es2020', logLevel: 'warning', define: { 'process.env.NODE_ENV': '"production"' } });
fs.copyFileSync(path.join(root, 'node_modules/sql.js/dist/sql-wasm-browser.wasm'), path.join(dist, 'sql-wasm.wasm'));

const cp = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(path.join(root, 'renderer'))) cp(f, path.join(dist, path.relative(path.join(root, 'renderer'), f)));
for (const f of walk(path.join(root, 'web', 'public'))) cp(f, path.join(dist, path.relative(path.join(root, 'web', 'public'), f)));

let html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
html = html.replace('<link rel="stylesheet" href="app.css" />', '<link rel="manifest" href="manifest.webmanifest" />\n<meta name="theme-color" content="#0E6B57" />\n<link rel="icon" href="icons/icon-192.png" />\n<link rel="apple-touch-icon" href="icons/icon-192.png" />\n<link rel="stylesheet" href="app.css" />\n<link rel="stylesheet" href="pwa.css" />');
html = html.replace('<script src="app.js"></script>', '<script src="core.js"></script>\n<script src="app.js"></script>\n<script src="pwa.js"></script>');
fs.writeFileSync(path.join(dist, 'index.html'), html);

// service worker: precache every file, cache name changes with content
const files = walk(dist).map((f) => './' + path.relative(dist, f).split(path.sep).join('/')).filter((f) => f !== '/sw.js');
const h = crypto.createHash('sha1');
for (const f of files) h.update(f).update(fs.readFileSync(path.join(dist, f)));
const ver = h.digest('hex').slice(0, 10);
const sw = fs.readFileSync(path.join(root, 'web', 'sw.template.js'), 'utf8').replace('__VERSION__', ver).replace('__FILES__', JSON.stringify(['./', ...files]));
fs.writeFileSync(path.join(dist, 'sw.js'), sw);
console.log('dist built:', files.length, 'files, version', ver);
