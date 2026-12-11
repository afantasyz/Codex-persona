const { contextBridge, ipcRenderer } = require('electron');
const channels = {
  overview: 'overview', list: 'personas:list', readPersona: 'personas:read', writePersona: 'personas:write',
  applyPersona: 'personas:apply', createPersona: 'personas:create', legacy: 'personas:legacy',
  importPersona: 'personas:import', choosePersona: 'personas:choose', chooseProject: 'projects:choose',
  readRules: 'rules:read', writeRules: 'rules:write', readHooks: 'hooks:read', writeHooks: 'hooks:write',
  writeHookForm: 'hooks:form', requestRows: 'requests:read', requestRecord: 'requests:record',
  requestPreview: 'requests:preview', contextSettings: 'context:read', saveContext: 'context:write', openBackups: 'backups:open'
};
contextBridge.exposeInMainWorld('local', Object.fromEntries(Object.entries(channels).map(([method, channel]) =>
  [method, (...args) => ipcRenderer.invoke('local:' + channel, ...args)]
)));
