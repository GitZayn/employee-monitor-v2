'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  startTracker: cfg => ipcRenderer.invoke('tracker:start', cfg),
  stopTracker: () => ipcRenderer.invoke('tracker:stop'),
  trackerStatus: () => ipcRenderer.invoke('tracker:status'),
  hideToTray: () => ipcRenderer.invoke('app:hide-to-tray'),
  getScreenSourceId: () => ipcRenderer.invoke('screen:source-id'),
  onTrackerLog: cb => ipcRenderer.on('tracker:log', (_e, msg) => cb(msg)),
  onShareRequest: cb => ipcRenderer.on('share:request', (_e, data) => cb(data)),
  platform: process.platform
});
