'use strict';

// The only bridge between the renderer and the main process: a narrow, explicit API.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zeex', {
  ready: () => ipcRenderer.send('renderer:ready'),
  firstPaint: (at) => ipcRenderer.send('window:first-paint', at),
  getState: () => ipcRenderer.invoke('state:get'),
  setValue: (key, value) => ipcRenderer.send('value:set', { key, value }),
  save: () => ipcRenderer.invoke('settings:save'),
  saveAndPlay: (customCommand) => ipcRenderer.invoke('settings:save-and-play', customCommand),
  setAutoUpdate: (enabled) => ipcRenderer.invoke('launcher:set-auto-update', enabled),
  setDeveloper: (enabled) => ipcRenderer.invoke('launcher:set-developer', enabled),
  setCustomCommand: (payload) => ipcRenderer.invoke('launcher:set-custom', payload),
  checkSelfUpdate: () => ipcRenderer.invoke('self:check'),
  checkEngineUpdate: () => ipcRenderer.invoke('engine:check'),
  downloadSelfUpdate: () => ipcRenderer.invoke('self:download'),
  installSelfUpdate: () => ipcRenderer.invoke('self:install'),
  openReleasePage: () => ipcRenderer.send('self:open'),
  chooseGame: () => ipcRenderer.invoke('game:choose'),
  setupGpu: () => ipcRenderer.invoke('gpu:setup'),
  openGameFolder: () => ipcRenderer.send('folder:open'),
  openLogs: () => ipcRenderer.send('logs:open'),
  minimize: () => ipcRenderer.send('window:minimize'),
  toggleMaximize: () => ipcRenderer.send('window:toggle-max'),
  close: () => ipcRenderer.send('window:close'),
  closeDecision: (decision) => ipcRenderer.invoke('close:decision', decision),
  listSaves: () => ipcRenderer.invoke('saves:list'),
  backupSave: (title, overwrite = false) =>
    ipcRenderer.invoke('saves:backup', overwrite ? { title, overwrite: true } : title),
  restoreSave: (name, scope) => ipcRenderer.invoke('saves:restore', { name, scope }),
  deleteBackup: (name) => ipcRenderer.invoke('saves:delete-backup', name),
  renameBackup: (name, title) => ipcRenderer.invoke('saves:rename-backup', { name, title }),
  openBackupFolder: (name) => ipcRenderer.invoke('saves:open-folder', name),
  onState: (callback) => ipcRenderer.on('state', (event, payload) => callback(payload)),
  onStatus: (callback) => ipcRenderer.on('status', (event, payload) => callback(payload)),
  onCloseRequest: (callback) => ipcRenderer.on('close-request', (event, payload) => callback(payload)),
  onWindowState: (callback) => ipcRenderer.on('window:state', (event, payload) => callback(payload)),
});
