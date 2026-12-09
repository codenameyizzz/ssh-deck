const { app, BrowserWindow, ipcMain, dialog, Notification, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { SSHManager } = require('./sshManager');
const { ChameleonClient, DEFAULT_AUTH_URL } = require('./chameleonClient');
const { runNodeBackup, listBackupArchives } = require('./backupManager');

if (process.platform === 'win32') {
  app.setAppUserModelId('com.local.sshdeck');
}

let mainWindow = null;
let sshManager = null;
const chameleonClient = new ChameleonClient();

let hostsFilePath = null;
let logFilePath = null;
let chameleonConfigPath = null;
let guardStatePath = null;
let defaultBackupDir = null;

let latestChameleonSnapshot = null;
let latestChameleonError = null;
let guardTimer = null;
let guardInFlight = false;

function resolveDataPaths() {
  const rootDir = path.join(__dirname, '..', '..');
  const bundledHosts = fs.existsSync(path.join(rootDir, 'hosts.json'))
    ? path.join(rootDir, 'hosts.json')
    : path.join(rootDir, 'hosts.example.json');

  if (app.isPackaged) {
    const userDir = app.getPath('userData');
    hostsFilePath = path.join(userDir, 'hosts.json');
    logFilePath = path.join(userDir, 'ssh-login-history.log');
    chameleonConfigPath = path.join(userDir, 'chameleon-config.json');
    guardStatePath = path.join(userDir, 'guard-state.json');
    defaultBackupDir = path.join(app.getPath('documents'), 'SSH-Deck-Backups');
    if (!fs.existsSync(hostsFilePath) && fs.existsSync(bundledHosts)) {
      fs.writeFileSync(hostsFilePath, fs.readFileSync(bundledHosts, 'utf8'), 'utf8');
    }
  } else {
    hostsFilePath = path.join(rootDir, 'hosts.json');
    logFilePath = path.join(rootDir, 'ssh-login-history.log');
    chameleonConfigPath = path.join(rootDir, 'chameleon-config.json');
    guardStatePath = path.join(rootDir, 'guard-state.json');
    defaultBackupDir = path.join(rootDir, 'backups');
    if (!fs.existsSync(hostsFilePath) && fs.existsSync(path.join(rootDir, 'hosts.example.json'))) {
      fs.writeFileSync(hostsFilePath, fs.readFileSync(path.join(rootDir, 'hosts.example.json'), 'utf8'), 'utf8');
    }
  }
}

function defaultChameleonConfig() {
  return {
    authUrl: DEFAULT_AUTH_URL,
    appCredId: '',
    appCredSecret: '',
    pollIntervalSec: 120,
    notificationsEnabled: true,
    notifyThresholdsHours: [48, 12, 3, 1],
    autoExtendEnabled: false,
    autoExtendLeadHours: 47.5,
    autoExtendTargetDays: 6.9,
    autoBackupEnabled: true,
    autoBackupLeadHours: 2,
    backupLocalDir: defaultBackupDir || '',
    backupRemotePaths: '/home/cc',
    defaultPrivateKeyPath: 'C:\\key\\yizzz-mj-trace.pem',
    defaultUsername: 'cc'
  };
}

function loadChameleonConfig() {
  const base = defaultChameleonConfig();
  try {
    if (!fs.existsSync(chameleonConfigPath)) return base;
    const raw = JSON.parse(fs.readFileSync(chameleonConfigPath, 'utf8'));
    return { ...base, ...(raw || {}) };
  } catch {
    return base;
  }
}

function saveChameleonConfig(cfg) {
  const merged = { ...defaultChameleonConfig(), ...(cfg || {}) };
  fs.writeFileSync(chameleonConfigPath, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

function loadGuardState() {
  try {
    if (!fs.existsSync(guardStatePath)) return { fired: {} };
    const parsed = JSON.parse(fs.readFileSync(guardStatePath, 'utf8'));
    return parsed && typeof parsed.fired === 'object' ? parsed : { fired: {} };
  } catch {
    return { fired: {} };
  }
}

function saveGuardState(st) {
  try {
    fs.writeFileSync(guardStatePath, JSON.stringify(st, null, 2), 'utf8');
  } catch {}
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

function pushDesktopNotification(title, body) {
  try {
    if (Notification.isSupported()) {
      const n = new Notification({ title, body, silent: false });
      n.show();
    }
  } catch {}
}

function normalizeName(name) {
  return String(name || '').trim().replace(/\.+$/, '').toLowerCase();
}

function findMatchingHostForLease(lease, hosts, instances) {
  const normLease = normalizeName(lease.name);
  let found = hosts.find((h) => normalizeName(h.name) === normLease);
  if (found) return found;

  // Try matching via Nova instance floating IP
  const inst = (instances || []).find((i) => normalizeName(i.name) === normLease);
  if (inst && inst.floatingIp) {
    found = hosts.find((h) => h.host === inst.floatingIp);
    if (found) return found;
  }

  // Try matching via nodeNames prefix (e.g. P3-SSD-005 -> ssd-005)
  for (const nn of (lease.nodeNames || [])) {
    const m = String(nn).match(/ssd-(\d+)/i);
    if (m) {
      const token = `ssd-${m[1]}`.toLowerCase();
      found = hosts.find((h) => normalizeName(h.name).includes(token));
      if (found) return found;
    }
  }
  return null;
}

async function pollChameleonAndGuard(manual = false) {
  const cfg = loadChameleonConfig();
  if (!cfg.appCredId || !cfg.appCredSecret) {
    latestChameleonSnapshot = null;
    latestChameleonError = null;
    sendToRenderer('chameleon:snapshot', { configured: false, snapshot: null, error: null });
    return { configured: false, snapshot: null, error: null };
  }
  if (guardInFlight) {
    return { configured: true, snapshot: latestChameleonSnapshot, error: latestChameleonError };
  }

  guardInFlight = true;
  try {
    const snapshot = await chameleonClient.getSnapshot(cfg);
    latestChameleonSnapshot = snapshot;
    latestChameleonError = null;
    sendToRenderer('chameleon:snapshot', { configured: true, snapshot, error: null });

    if (manual) {
      sshManager.appendLog(
        'info',
        'chameleon',
        'CHI@UC',
        `Synced ${snapshot.leases.length} lease(s) & ${snapshot.instances.length} instance(s) from ${snapshot.projectName || 'CHI@UC'}`
      );
    }

    await evaluateLeaseGuardRules(cfg, snapshot);
    return { configured: true, snapshot, error: null };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    latestChameleonError = msg;
    sendToRenderer('chameleon:snapshot', { configured: true, snapshot: latestChameleonSnapshot, error: msg });
    sshManager.appendLog('error', 'chameleon', 'CHI@UC', `Poll failed: ${msg}`);
    return { configured: true, snapshot: latestChameleonSnapshot, error: msg };
  } finally {
    guardInFlight = false;
  }
}

async function evaluateLeaseGuardRules(cfg, snapshot) {
  const guardState = loadGuardState();
  let stateChanged = false;
  const hosts = loadHosts();

  for (const lease of (snapshot.leases || [])) {
    if (lease.status === 'ERROR') {
      const errKey = `err:${lease.id}`;
      if (!guardState.fired[errKey]) {
        guardState.fired[errKey] = new Date().toISOString();
        stateChanged = true;
        sshManager.appendLog('error', 'chameleon', lease.name, 'Lease is in ERROR state on CHI@UC');
        if (cfg.notificationsEnabled) {
          pushDesktopNotification(
            `SSH Deck — Lease ERROR: ${lease.name}`,
            `Lease ${lease.name} is currently in ERROR state on CHI@UC.`
          );
        }
      }
      continue;
    }

    if (lease.status !== 'ACTIVE' || lease.remainingHours <= 0) continue;

    // 1. Threshold notifications (48h, 12h, 3h, 1h)
    if (cfg.notificationsEnabled) {
      const thresholds = Array.isArray(cfg.notifyThresholdsHours) ? cfg.notifyThresholdsHours : [48, 12, 3, 1];
      for (const hr of thresholds) {
        if (lease.remainingHours <= hr) {
          const key = `notify:${lease.id}:${lease.endIso}:${hr}`;
          if (!guardState.fired[key]) {
            guardState.fired[key] = new Date().toISOString();
            stateChanged = true;
            const queueNote = lease.blockedAfter
              ? 'Another booking is queued behind this host — back up before expiry!'
              : (hr <= 48 ? '48h extend window is open; slot behind appears free.' : 'Check calendar before expiry.');
            pushDesktopNotification(
              `SSH Deck — Lease ${lease.name} (< ${hr}h left)`,
              `Ends in ${lease.remainingHours.toFixed(1)}h. ${queueNote}`
            );
            sshManager.appendLog('warn', 'chameleon', lease.name, `Expiry alert (<=${hr}h left): ${queueNote}`);
          }
        }
      }
    }

    // 2. Auto-Extend inside 48h window if enabled and unblocked
    if (cfg.autoExtendEnabled && lease.remainingHours <= Number(cfg.autoExtendLeadHours || 47.5) && !lease.blockedAfter) {
      const extKey = `autoext:${lease.id}:${lease.endIso}`;
      if (!guardState.fired[extKey]) {
        guardState.fired[extKey] = new Date().toISOString();
        stateChanged = true;
        try {
          const maxBeforeMs = lease.nextBookingStartIso ? new Date(lease.nextBookingStartIso).getTime() : null;
          const res = await chameleonClient.extendLease(cfg, lease.id, {
            targetDaysFromNow: Number(cfg.autoExtendTargetDays || 6.9),
            maxBeforeMs
          });
          sshManager.appendLog('success', 'chameleon', lease.name, `Auto-extended lease until ${res.newEndUtc} UTC`);
          if (cfg.notificationsEnabled) {
            pushDesktopNotification(
              `SSH Deck — Auto-Extended ${lease.name}`,
              `Lease automatically extended to ${res.newEndUtc} UTC.`
            );
          }
        } catch (extErr) {
          sshManager.appendLog('warn', 'chameleon', lease.name, `Auto-extend skipped/failed: ${extErr.message}`);
        }
      }
    }

    // 3. Pre-Expiry Auto-Backup (default H-2h before expiry)
    if (cfg.autoBackupEnabled && lease.remainingHours <= Number(cfg.autoBackupLeadHours || 2)) {
      const bkKey = `autobackup:${lease.id}:${lease.endIso}`;
      if (!guardState.fired[bkKey]) {
        const matchedHost = findMatchingHostForLease(lease, hosts, snapshot.instances);
        if (matchedHost) {
          guardState.fired[bkKey] = new Date().toISOString();
          stateChanged = true;
          try {
            const meta = await runNodeBackup(sshManager, matchedHost, {
              backupLocalDir: cfg.backupLocalDir || defaultBackupDir,
              remotePaths: cfg.backupRemotePaths,
              reason: `auto-pre-expiry (${lease.remainingHours.toFixed(1)}h left)`
            });
            sendToRenderer('backup:updated', listBackupArchives(cfg.backupLocalDir || defaultBackupDir));
            if (cfg.notificationsEnabled) {
              pushDesktopNotification(
                `SSH Deck — Pre-Expiry Backup Saved`,
                `${matchedHost.name} backed up to ${meta.fileName} (${(meta.bytes / 1048576).toFixed(2)} MB).`
              );
            }
          } catch (bkErr) {
            if (cfg.notificationsEnabled) {
              pushDesktopNotification(
                `SSH Deck — Pre-Expiry Backup Failed`,
                `${matchedHost.name}: ${bkErr.message}`
              );
            }
          }
        }
      }
    }
  }

  if (stateChanged) saveGuardState(guardState);
}

function restartGuardScheduler() {
  if (guardTimer) {
    clearInterval(guardTimer);
    guardTimer = null;
  }
  const cfg = loadChameleonConfig();
  if (!cfg.appCredId || !cfg.appCredSecret) return;
  const intervalMs = Math.max(30, Number(cfg.pollIntervalSec) || 120) * 1000;
  guardTimer = setInterval(() => {
    pollChameleonAndGuard(false);
  }, intervalMs);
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

  ipcMain.handle('ssh:getStates', () => sshManager.getAllStates(loadHosts()));

  ipcMain.handle('ssh:connect', async (_ev, hostId) => {
    const host = loadHosts().find((h) => h.id === hostId);
    if (!host) throw new Error(`Host not found: ${hostId}`);
    return sshManager.connect(host);
  });

  ipcMain.handle('ssh:disconnect', (_ev, hostId) => sshManager.disconnect(hostId));

  ipcMain.handle('ssh:connectAll', async () => {
    const hosts = loadHosts();
    return Promise.all(hosts.map((h) => sshManager.connect(h)));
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

  // Chameleon Lease Guard IPC
  ipcMain.handle('chameleon:getConfig', () => loadChameleonConfig());

  ipcMain.handle('chameleon:saveConfig', async (_ev, partialCfg) => {
    const saved = saveChameleonConfig(partialCfg);
    chameleonClient.invalidateToken();
    restartGuardScheduler();
    if (saved.appCredId && saved.appCredSecret) {
      pollChameleonAndGuard(true);
    } else {
      latestChameleonSnapshot = null;
      latestChameleonError = null;
      sendToRenderer('chameleon:snapshot', { configured: false, snapshot: null, error: null });
    }
    return saved;
  });

  ipcMain.handle('chameleon:test', async (_ev, testCfg) => {
    const cfg = { ...loadChameleonConfig(), ...(testCfg || {}) };
    return chameleonClient.testConnection(cfg);
  });

  ipcMain.handle('chameleon:refresh', async () => pollChameleonAndGuard(true));

  ipcMain.handle('chameleon:getSnapshot', () => {
    const cfg = loadChameleonConfig();
    return {
      configured: Boolean(cfg.appCredId && cfg.appCredSecret),
      snapshot: latestChameleonSnapshot,
      error: latestChameleonError
    };
  });

  ipcMain.handle('chameleon:extendLease', async (_ev, { leaseId, options }) => {
    const cfg = loadChameleonConfig();
    const res = await chameleonClient.extendLease(cfg, leaseId, options || {});
    sshManager.appendLog('success', 'chameleon', leaseId, `Extended lease until ${res.newEndUtc} UTC`);
    if (cfg.notificationsEnabled) {
      pushDesktopNotification('SSH Deck — Lease Extended', `Lease extended until ${res.newEndUtc} UTC.`);
    }
    await pollChameleonAndGuard(false);
    return res;
  });

  ipcMain.handle('chameleon:syncInstances', async () => {
    const cfg = loadChameleonConfig();
    const snap = latestChameleonSnapshot || (await chameleonClient.getSnapshot(cfg));
    const hosts = loadHosts();
    let added = 0;
    let updated = 0;

    for (const inst of (snap.instances || [])) {
      if (!inst.floatingIp) continue;
      const existing = hosts.find(
        (h) => normalizeName(h.name) === normalizeName(inst.name) || h.host === inst.floatingIp
      );
      if (existing) {
        if (existing.host !== inst.floatingIp || existing.name !== inst.name) {
          existing.host = inst.floatingIp;
          existing.name = inst.name;
          updated++;
        }
      } else {
        hosts.push({
          id: inst.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28) || `node-${Date.now()}`,
          name: inst.name,
          host: inst.floatingIp,
          port: 22,
          username: cfg.defaultUsername || 'cc',
          privateKeyPath: cfg.defaultPrivateKeyPath || 'C:\\key\\yizzz-mj-trace.pem',
          group: snap.projectName || 'chameleon'
        });
        added++;
      }
    }

    saveHosts(hosts);
    sendToRenderer('hosts:updated', hosts);
    sshManager.appendLog('success', 'chameleon', 'CHI@UC', `Synced instances: ${added} added, ${updated} updated`);
    return { ok: true, added, updated, hosts };
  });

  // Backup IPC
  ipcMain.handle('backup:runNode', async (_ev, { hostId }) => {
    const cfg = loadChameleonConfig();
    const host = loadHosts().find((h) => h.id === hostId);
    if (!host) throw new Error(`Host not found: ${hostId}`);
    const meta = await runNodeBackup(sshManager, host, {
      backupLocalDir: cfg.backupLocalDir || defaultBackupDir,
      remotePaths: cfg.backupRemotePaths,
      reason: 'manual'
    });
    const list = listBackupArchives(cfg.backupLocalDir || defaultBackupDir);
    sendToRenderer('backup:updated', list);
    if (cfg.notificationsEnabled) {
      pushDesktopNotification(
        `SSH Deck — Backup Completed`,
        `${host.name} saved to ${meta.fileName} (${(meta.bytes / 1048576).toFixed(2)} MB).`
      );
    }
    return { ok: true, meta, archives: list };
  });

  ipcMain.handle('backup:runAll', async () => {
    const cfg = loadChameleonConfig();
    const hosts = loadHosts();
    const results = [];
    for (const h of hosts) {
      try {
        const meta = await runNodeBackup(sshManager, h, {
          backupLocalDir: cfg.backupLocalDir || defaultBackupDir,
          remotePaths: cfg.backupRemotePaths,
          reason: 'manual-batch'
        });
        results.push({ hostId: h.id, name: h.name, ok: true, meta });
      } catch (err) {
        results.push({ hostId: h.id, name: h.name, ok: false, error: err.message });
      }
    }
    const list = listBackupArchives(cfg.backupLocalDir || defaultBackupDir);
    sendToRenderer('backup:updated', list);
    const okCount = results.filter((r) => r.ok).length;
    if (cfg.notificationsEnabled) {
      pushDesktopNotification(
        `SSH Deck — Batch Backup Finished`,
        `Backed up ${okCount} / ${results.length} node(s) to ${cfg.backupLocalDir || defaultBackupDir}.`
      );
    }
    return { results, archives: list };
  });

  ipcMain.handle('backup:list', () => {
    const cfg = loadChameleonConfig();
    return listBackupArchives(cfg.backupLocalDir || defaultBackupDir);
  });

  ipcMain.handle('backup:pickDir', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Local Backup Folder',
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths.length) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('backup:openDir', async () => {
    const cfg = loadChameleonConfig();
    const dir = cfg.backupLocalDir || defaultBackupDir;
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
    return { ok: true, dir };
  });

  ipcMain.handle('notify:test', () => {
    pushDesktopNotification(
      'SSH Deck — Lease Guard Active',
      'Windows desktop notifications are working. Expiry alerts and backup confirmations will appear here.'
    );
    return { ok: true };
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
    logFilePath,
    chameleonConfigPath,
    defaultBackupDir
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
  sshManager.appendLog('info', 'system', 'SSH Deck', 'Desktop console v1.1.0 started');

  registerIpc();
  createWindow();
  restartGuardScheduler();
  setTimeout(() => pollChameleonAndGuard(false), 1500);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  if (guardTimer) clearInterval(guardTimer);
  if (sshManager) sshManager.disconnectAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
