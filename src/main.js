'use strict';
const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { open } = require('./db');
const { build } = require('./handlers');

let db, win;

function dbPath() {
  const dir = path.join(app.getPath('userData'), 'data');
  require('fs').mkdirSync(dir, { recursive: true });
  return path.join(dir, 'pos.db');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: '#F4F1EA',
    show: false,
    autoHideMenuBar: true,
    title: 'من الإبرة للصاروخ — نظام نقاط البيع',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
}

app.whenReady().then(() => {
  db = open(dbPath());
  const imagesDir = path.join(app.getPath('userData'), 'data', 'images');
  require('fs').mkdirSync(imagesDir, { recursive: true });
  const dispatch = build(db, { imagesDir });
  ipcMain.handle('api', async (event, { channel, payload }) => dispatch(channel, payload));

  /* A text-mode thermal printer has no Arabic glyphs, so any document printed as text comes out as
     "?"s. Receipts are drawn as bitmaps by the renderer; for the documents that follow their filters
     (the shift report, the reports centre) the honest source is what is on screen, so the window
     captures that region and the renderer prints the image. */
  ipcMain.handle('print:capture', async (event, rect) => {
    const target = BrowserWindow.fromWebContents(event.sender) || win;
    if (!target) return { ok: false, error: 'no window' };
    const r = rect && rect.width > 0 && rect.height > 0
      ? { x: Math.max(0, Math.round(rect.x)), y: Math.max(0, Math.round(rect.y)), width: Math.round(rect.width), height: Math.round(rect.height) }
      : undefined;
    const image = await target.webContents.capturePage(r);
    if (!image || image.isEmpty()) return { ok: false, error: 'capture came back empty' };
    return { ok: true, dataUrl: image.toDataURL(), width: image.getSize().width, height: image.getSize().height };
  });

  ipcMain.handle('print:receipt', async () => {
    const w = BrowserWindow.fromWebContents(ipcMain.webContents ? undefined : undefined);
    return new Promise((resolve) => {
      win.webContents.print({ silent: false, printBackground: true }, (ok, reason) => resolve({ ok, reason }));
    });
  });

  ipcMain.handle('app:paths', () => ({
    db: dbPath(),
    userData: app.getPath('userData'),
    imagesDir,
    imageBase: 'file://' + imagesDir.replace(/\\/g, '/'),
  }));

  ipcMain.handle('app:openDataFolder', () => shell.openPath(app.getPath('userData')));

  createWindow();

  /* dev hook: CAPTURE_PATH=/tmp/x.png npm start -> saves a screenshot of the real window and quits */
  if (process.env.CAPTURE_PATH) {
    win.webContents.on('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 2500));
      const img = await win.webContents.capturePage();
      require('fs').writeFileSync(process.env.CAPTURE_PATH, img.toPNG());
      app.quit();
    });
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { try { db && db.close(); } catch (e) {} });
