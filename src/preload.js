'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  invoke: (channel, payload) => ipcRenderer.invoke('api', { channel, payload }),
  printReceipt: () => ipcRenderer.invoke('print:receipt'),
  paths: () => ipcRenderer.invoke('app:paths'),
  openDataFolder: () => ipcRenderer.invoke('app:openDataFolder'),
  isDesktop: true,
});
