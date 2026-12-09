const { contextBridge, ipcRenderer } = require('electron');

function onChannel(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('sshDeck', {
  hosts: {
    list: () => ipcRenderer.invoke('hosts:list'),
    save: (host) => ipcRenderer.invoke('hosts:save', host),
    remove: (hostId) => ipcRenderer.invoke('hosts:delete', hostId),
    pickKey: () => ipcRenderer.invoke('dialog:pickKey')
  },
  ssh: {
    getStates: () => ipcRenderer.invoke('ssh:getStates'),
    connect: (hostId) => ipcRenderer.invoke('ssh:connect', hostId),
    disconnect: (hostId) => ipcRenderer.invoke('ssh:disconnect', hostId),
    connectAll: () => ipcRenderer.invoke('ssh:connectAll'),
    disconnectAll: () => ipcRenderer.invoke('ssh:disconnectAll'),
    openShell: (hostId, cols, rows) => ipcRenderer.invoke('ssh:shellOpen', { hostId, cols, rows }),
    writeShell: (hostId, data) => ipcRenderer.send('ssh:shellInput', { hostId, data }),
    resizeShell: (hostId, cols, rows) => ipcRenderer.send('ssh:shellResize', { hostId, cols, rows }),
    restartShell: (hostId, cols, rows) => ipcRenderer.invoke('ssh:shellRestart', { hostId, cols, rows })
  },
  sftp: {
    list: (hostId, dirPath) => ipcRenderer.invoke('sftp:list', { hostId, dirPath }),
    read: (hostId, filePath) => ipcRenderer.invoke('sftp:read', { hostId, filePath }),
    download: (hostId, remotePath, suggestedName) =>
      ipcRenderer.invoke('sftp:download', { hostId, remotePath, suggestedName })
  },
  chameleon: {
    getConfig: () => ipcRenderer.invoke('chameleon:getConfig'),
    saveConfig: (cfg) => ipcRenderer.invoke('chameleon:saveConfig', cfg),
    test: (cfg) => ipcRenderer.invoke('chameleon:test', cfg),
    refresh: () => ipcRenderer.invoke('chameleon:refresh'),
    getSnapshot: () => ipcRenderer.invoke('chameleon:getSnapshot'),
    extendLease: (leaseId, options) => ipcRenderer.invoke('chameleon:extendLease', { leaseId, options }),
    syncInstances: () => ipcRenderer.invoke('chameleon:syncInstances')
  },
  backup: {
    runNode: (hostId) => ipcRenderer.invoke('backup:runNode', { hostId }),
    runAll: () => ipcRenderer.invoke('backup:runAll'),
    list: () => ipcRenderer.invoke('backup:list'),
    pickDir: () => ipcRenderer.invoke('backup:pickDir'),
    openDir: () => ipcRenderer.invoke('backup:openDir')
  },
  ui: {
    setTheme: (theme) => ipcRenderer.invoke('ui:setTheme', theme),
    getLogs: () => ipcRenderer.invoke('logs:getRecent'),
    getPaths: () => ipcRenderer.invoke('app:getPaths'),
    testNotification: () => ipcRenderer.invoke('notify:test')
  },
  events: {
    onStatus: (cb) => onChannel('ssh:status', cb),
    onTelemetry: (cb) => onChannel('ssh:telemetry', cb),
    onPtyData: (cb) => onChannel('ssh:pty-data', cb),
    onPtyExit: (cb) => onChannel('ssh:pty-exit', cb),
    onLog: (cb) => onChannel('ssh:log', cb),
    onChameleonSnapshot: (cb) => onChannel('chameleon:snapshot', cb),
    onHostsUpdated: (cb) => onChannel('hosts:updated', cb),
    onBackupUpdated: (cb) => onChannel('backup:updated', cb)
  }
});
