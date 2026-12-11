'use strict';

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { existsSync, realpathSync } = require('node:fs');
const path = require('node:path');
const local = require('./local.cjs');
const hookTools = require('./hook-tools.cjs');
const contextConfig = require('./context-config.cjs');

app.setName('Codex Persona');
let window;
const projects = new Set();
const project = (dir) => {
  if (dir === null) return null;
  if (!projects.has(dir)) throw new Error('请先选择项目目录。');
  return dir;
};
const endpoints = {
  overview: () => ({ home: local.home, backups: local.backups }),
  'personas:list': () => ({ ...local.currentPersona(), files: local.listPersonas() }),
  'personas:read': (file) => local.personaFile(file),
  'personas:write': (file, revision, text) => local.writePersona(file, revision, text),
  'personas:apply': (file, revision) => local.pointPersona(file, revision),
  'personas:create': (name) => local.createPersona(name),
  'personas:legacy': () => local.seedProfiles(),
  'personas:import': (id, name) => local.importPersona(id, name),
  'personas:choose': async () => {
    const result = await dialog.showOpenDialog(window, { title: '选择现有的人格文件', properties: ['openFile'], filters: [{ name: '指令文件', extensions: ['md', 'txt'] }] });
    return result.canceled ? null : local.registerPersona(result.filePaths[0]);
  },
  'projects:choose': async () => {
    const result = await dialog.showOpenDialog(window, { title: '选择 Codex 项目目录', properties: ['openDirectory'] });
    if (result.canceled) return null;
    const dir = realpathSync(result.filePaths[0]);
    projects.add(dir);
    return dir;
  },
  'rules:read': (dir, override) => local.rules(project(dir), override === true),
  'rules:write': (dir, override, revision, text) => local.writeRules(project(dir), override === true, revision, text),
  'hooks:read': (dir) => hookTools.readForm(project(dir)),
  'hooks:write': (dir, revision, text) => local.writeHooks(project(dir), revision, text),
  'hooks:form': (dir, revision, edits) => hookTools.changeHooks(project(dir), revision, edits, null),
  'requests:read': () => {
    const { recording, revision, invalid } = hookTools.readForm(null);
    return { recording, revision, invalid, rows: hookTools.logRows() };
  },
  'requests:record': (revision, enabled) => hookTools.changeHooks(null, revision, null, enabled),
  'requests:preview': (dir) => hookTools.preview(project(dir)),
  'context:read': () => contextConfig.readSettings(),
  'context:write': (revision, entries) => contextConfig.writeSettings(revision, entries),
  'backups:open': async () => {
    if (!existsSync(local.backups)) throw new Error('尚无备份。覆盖已有文件前会创建备份。');
    const error = await shell.openPath(local.backups);
    if (error) throw new Error(error);
  }
};
for (const [name, handle] of Object.entries(endpoints)) {
  ipcMain.handle('local:' + name, async (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame?.parent !== null) throw new Error('来源无效。');
    try { return { ok: true, value: await handle(...args) }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
}
function openWindow() {
  window = new BrowserWindow({
    title: 'Codex Persona', width: 1120, height: 800, minWidth: 740, minHeight: 560,
    autoHideMenuBar: true, backgroundColor: '#f6f5fa',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.loadFile('index.html');
  window.once('closed', () => { window = null; });
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (window?.isMinimized()) window.restore(); window?.focus(); });
  app.whenReady().then(openWindow);
  app.on('window-all-closed', () => app.quit());
}
