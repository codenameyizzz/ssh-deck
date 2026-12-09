const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const { SSHManager } = require('./sshManager');

let mainWindow = null;
let sshManager = null;
let hostsFilePath = null;
let logFilePath = null;

function resolveDataPaths() {
  const rootDir = path.join(__dirname, '..', '..');
  const bundledHosts = fs.existsSync(path.join(rootDir, 'hosts.json'))
    ? path.join(rootDir, 'hosts.json')
    : path.join(rootDir, 'hosts.example.json');
  if (app.isPackaged) {
    const userDir = app.getPath('userData');
    hostsFilePath = path.join(userDir, 'hosts.json');
    logFilePath = path.join(userDir, 'ssh-login-history.log');
    if (!fs.existsSync(hostsFilePath) && fs.existsSync(bundledHosts)) {
      fs.writeFileSync(hostsFilePath, fs.readFileSync(bundledHosts, 'utf8'), 'utf8');
    }
  } else {
    hostsFilePath = path.join(rootDir, 'hosts.json');
    logFilePath = path.join(rootDir, 'ssh-login-history.log');
    if (!fs.existsSync(hostsFilePath) && fs.existsSync(path.join(rootDir, 'hosts.example.json'))) {
      fs.writeFileSync(hostsFilePath, fs.readFileSync(path.join(rootDir, 'hosts.example.json'), 'utf8'), 'utf8');
    }
  }
}

function loadHosts() {
  try {
    if (!fs.existsSync(hostsFilePath)) return [];
    const raw = fs.readFileSync(hostsFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHosts(hosts) {
  fs.writeFileSync(hostsFilePath, JSON.stringify(hosts, null, 2), 'utf8');
}

function getTitleBarOverlay(theme) {
  if (theme === 'light') {
    return { color: '#F4F5F7', symbolColor: '#11151C', height: 42 };
  }
  return { color: '#111318', symbolColor: '#D6DBE5', height: 42 };
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0E1014',
    title: 'SSH Deck — Cloud Node Console',
    titleBarStyle: 'hidden',
    titleBarOverlay: getTitleBarOverlay('dark'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpc() {
  ipcMain.handle('hosts:list', () => loadHosts());

  ipcMain.handle('hosts:save', (_ev, host) => {
    const hosts = loadHosts();
    const clean = {
      id: (host.id || `node-${Date.now()}`).trim(),
      name: (host.name || host.host).trim(),
      host: (host.host || '').trim(),
      port: Number(host.port) || 22,
      username: (host.username || 'cc').trim(),
      privateKeyPath: (host.privateKeyPath || '').trim(),
      group: (host.group || 'default').trim()
    };
    const idx = hosts.findIndex((h) => h.id === clean.id);
    if (idx >= 0) hosts[idx] = clean;
    else hosts.push(clean);
    saveHosts(hosts);
    sshManager.appendLog('info', clean.id, clean.name, `Saved host configuration (${clean.username}@${clean.host})`);
    return hosts;
  });

  ipcMain.handle('hosts:delete', (_ev, hostId) => {
    sshManager.disconnect(hostId);
    const hosts = loadHosts().filter((h) => h.id !== hostId);
    saveHosts(hosts);
    sshManager.appendLog('info', hostId, hostId, 'Removed host from inventory');
    return hosts;
  });

  ipcMain.handle('dialog:pickKey', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select SSH Private Key',
      properties: ['openFile'],
      filters: [
        { name: 'SSH Keys', extensions: ['pem', 'key', 'ppk', 'pub'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('ssh:getStates', () => {
    const hosts = loadHosts();
    return sshManager.getAllStates(hosts);
  });

  ipcMain.handle('ssh:connect', async (_ev, hostId) => {
    const host = loadHosts().find((h) => h.id === hostId);
    if (!host) throw new Error(`Host not found: ${hostId}`);
    return sshManager.connect(host);
  });

  ipcMain.handle('ssh:disconnect', (_ev, hostId) => sshManager.disconnect(hostId));

  ipcMain.handle('ssh:connectAll', async () => {
    const hosts = loadHosts();
    const results = await Promise.all(hosts.map((h) => sshManager.connect(h)));
    return results;
  });

  ipcMain.handle('ssh:disconnectAll', () => {
    sshManager.disconnectAll();
    return sshManager.getAllStates(loadHosts());
  });

  ipcMain.handle('ssh:shellOpen', (_ev, { hostId, cols, rows }) =>
    sshManager.openShell(hostId, cols, rows)
  );

  ipcMain.on('ssh:shellInput', (_ev, { hostId, data }) => {
    sshManager.writeShell(hostId, data);
  });

  ipcMain.on('ssh:shellResize', (_ev, { hostId, cols, rows }) => {
    sshManager.resizeShell(hostId, cols, rows);
  });

  ipcMain.handle('ssh:shellRestart', (_ev, { hostId, cols, rows }) =>
    sshManager.restartShell(hostId, cols, rows)
  );

  ipcMain.handle('sftp:list', (_ev, { hostId, dirPath }) =>
    sshManager.listDir(hostId, dirPath)
  );

  ipcMain.handle('sftp:read', (_ev, { hostId, filePath }) =>
    sshManager.readFile(hostId, filePath)
  );

  ipcMain.handle('sftp:download', async (_ev, { hostId, remotePath, suggestedName }) => {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Download Remote File',
      defaultPath: suggestedName || path.basename(remotePath)
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    return sshManager.downloadFile(hostId, remotePath, res.filePath);
  });

  ipcMain.handle('ui:setTheme', (_ev, theme) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setTitleBarOverlay(getTitleBarOverlay(theme));
      mainWindow.setBackgroundColor(theme === 'light' ? '#F4F5F7' : '#0E1014');
    }
    return { ok: true };
  });

  ipcMain.handle('logs:getRecent', () => sshManager.getRecentLogs());

  ipcMain.handle('app:getPaths', () => ({
    hostsFilePath,
    logFilePath
  }));
}

app.whenReady().then(() => {
  resolveDataPaths();
  sshManager = new SSHManager(logFilePath);
  sshManager.on('status', (payload) => sendToRenderer('ssh:status', payload));
  sshManager.on('telemetry', (payload) => sendToRenderer('ssh:telemetry', payload));
  sshManager.on('pty-data', (payload) => sendToRenderer('ssh:pty-data', payload));
  sshManager.on('pty-exit', (payload) => sendToRenderer('ssh:pty-exit', payload));
  sshManager.on('log', (payload) => sendToRenderer('ssh:log', payload));
  sshManager.appendLog('info', 'system', 'SSH Deck', 'Desktop console started');

  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (sshManager) sshManager.disconnectAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
