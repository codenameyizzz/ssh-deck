const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { Client } = require('ssh2');

const TELEMETRY_CMD = [
  "printf '===META===\\n'",
  'hostname',
  'uname -srm',
  'cat /proc/uptime',
  'cat /proc/loadavg',
  'hostname -I 2>/dev/null || true',
  'nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo',
  "printf '===CPU===\\n'",
  'head -n 1 /proc/stat',
  "printf '===MEM===\\n'",
  "grep -E '^(MemTotal|MemAvailable|MemFree|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo",
  "printf '===DF===\\n'",
  'df -B1 -P -x tmpfs -x devtmpfs -x squashfs -x overlay 2>/dev/null || df -B1 -P',
  "printf '===LSBLK===\\n'",
  'lsblk -b -P -o NAME,SIZE,TYPE,MOUNTPOINT,MODEL,ROTA,FSTYPE 2>/dev/null || true',
  "printf '===NET===\\n'",
  'cat /proc/net/dev',
  "printf '===PS===\\n'",
  'ps -eo pid,user,pcpu,pmem,comm --sort=-pcpu 2>/dev/null | head -n 11 || ps aux | head -n 11'
].join('\n');

const MAX_PTY_BUFFER = 65536;
const HISTORY_LEN = 32;

function formatPermissions(mode) {
  if (typeof mode !== 'number') return '----------';
  const typeBits = mode & 0o170000;
  let typeChar = '-';
  if (typeBits === 0o040000) typeChar = 'd';
  else if (typeBits === 0o120000) typeChar = 'l';
  else if (typeBits === 0o020000) typeChar = 'c';
  else if (typeBits === 0o060000) typeChar = 'b';
  const chars = 'rwxrwxrwx';
  let out = typeChar;
  for (let i = 0; i < 9; i++) {
    out += (mode & (1 << (8 - i))) ? chars[i] : '-';
  }
  return out;
}

function parseTelemetry(raw, session, rttMs) {
  const sections = {};
  let current = null;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^===([A-Z]+)===$/);
    if (m) {
      current = m[1];
      sections[current] = [];
    } else if (current) {
      sections[current].push(line);
    }
  }

  // META
  const metaLines = sections.META || [];
  const remoteHostname = (metaLines[0] || '').trim();
  const kernel = (metaLines[1] || '').trim();
  const uptimeSec = parseFloat(((metaLines[2] || '').trim().split(/\s+/)[0]) || '0') || 0;
  const loadParts = ((metaLines[3] || '').trim().split(/\s+/)).slice(0, 3);
  const internalIps = (metaLines[4] || '').trim().split(/\s+/).filter(Boolean);
  const cpuCores = parseInt((metaLines[5] || '1').trim(), 10) || 1;

  // CPU delta
  let cpuPercent = 0;
  const cpuLine = (sections.CPU || [])[0] || '';
  const cpuFields = cpuLine.trim().split(/\s+/).slice(1).map((n) => parseInt(n, 10) || 0);
  if (cpuFields.length >= 4) {
    const idle = (cpuFields[3] || 0) + (cpuFields[4] || 0);
    const total = cpuFields.reduce((acc, v) => acc + v, 0);
    if (session.prevCpuTicks) {
      const diffTotal = total - session.prevCpuTicks.total;
      const diffIdle = idle - session.prevCpuTicks.idle;
      if (diffTotal > 0) {
        cpuPercent = Math.max(0, Math.min(100, ((diffTotal - diffIdle) / diffTotal) * 100));
      }
    }
    session.prevCpuTicks = { idle, total };
  }

  // MEM
  const memMap = {};
  for (const line of (sections.MEM || [])) {
    const m = line.match(/^(\w+):\s+(\d+)/);
    if (m) memMap[m[1]] = parseInt(m[2], 10) * 1024; // bytes
  }
  const memTotal = memMap.MemTotal || 0;
  const memAvailable = memMap.MemAvailable != null
    ? memMap.MemAvailable
    : ((memMap.MemFree || 0) + (memMap.Buffers || 0) + (memMap.Cached || 0));
  const memUsed = Math.max(0, memTotal - memAvailable);
  const memPercent = memTotal > 0 ? (memUsed / memTotal) * 100 : 0;
  const swapTotal = memMap.SwapTotal || 0;
  const swapUsed = Math.max(0, swapTotal - (memMap.SwapFree || 0));

  // DF
  const mounts = [];
  const dfLines = (sections.DF || []).slice(1);
  for (const line of dfLines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 6 && parts[0].startsWith('/')) {
      const size = parseInt(parts[1], 10) || 0;
      const used = parseInt(parts[2], 10) || 0;
      const avail = parseInt(parts[3], 10) || 0;
      const usePct = parseInt(parts[4].replace('%', ''), 10) || 0;
      const mountpoint = parts.slice(5).join(' ');
      mounts.push({ filesystem: parts[0], size, used, avail, usePct, mountpoint });
    }
  }

  // LSBLK
  const blockDevices = [];
  for (const line of (sections.LSBLK || [])) {
    if (!line.trim()) continue;
    const obj = {};
    const re = /([A-Z0-9_]+)="([^"]*)"/g;
    let match;
    while ((match = re.exec(line)) !== null) {
      obj[match[1]] = match[2];
    }
    if (obj.NAME && (obj.TYPE === 'disk' || obj.TYPE === 'part' || obj.TYPE === 'lvm')) {
      blockDevices.push({
        name: obj.NAME,
        size: parseInt(obj.SIZE, 10) || 0,
        type: obj.TYPE,
        mountpoint: obj.MOUNTPOINT || '',
        model: (obj.MODEL || '').trim(),
        rotational: obj.ROTA === '1',
        fstype: obj.FSTYPE || ''
      });
    }
  }

  // NET
  let rxTotal = 0;
  let txTotal = 0;
  for (const line of (sections.NET || []).slice(2)) {
    const parts = line.trim().split(/[:\s]+/).filter(Boolean);
    if (parts.length >= 10 && parts[0] !== 'lo') {
      rxTotal += parseInt(parts[1], 10) || 0;
      txTotal += parseInt(parts[9], 10) || 0;
    }
  }
  const nowTs = Date.now();
  let rxBps = 0;
  let txBps = 0;
  if (session.prevNet) {
    const dt = (nowTs - session.prevNet.ts) / 1000;
    if (dt > 0.2) {
      rxBps = Math.max(0, (rxTotal - session.prevNet.rx) / dt);
      txBps = Math.max(0, (txTotal - session.prevNet.tx) / dt);
    }
  }
  session.prevNet = { rx: rxTotal, tx: txTotal, ts: nowTs };

  // PS
  const processes = [];
  for (const line of (sections.PS || []).slice(1)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 5) {
      processes.push({
        pid: parts[0],
        user: parts[1],
        cpu: parseFloat(parts[2]) || 0,
        mem: parseFloat(parts[3]) || 0,
        command: parts.slice(4).join(' ')
      });
    }
  }

  session.cpuHistory.push(Number(cpuPercent.toFixed(1)));
  if (session.cpuHistory.length > HISTORY_LEN) session.cpuHistory.shift();
  session.memHistory.push(Number(memPercent.toFixed(1)));
  if (session.memHistory.length > HISTORY_LEN) session.memHistory.shift();

  return {
    timestamp: new Date().toISOString(),
    rttMs,
    remoteHostname,
    kernel,
    uptimeSec,
    loadAvg: loadParts,
    internalIps,
    cpuCores,
    cpuPercent: Number(cpuPercent.toFixed(1)),
    memTotal,
    memUsed,
    memPercent: Number(memPercent.toFixed(1)),
    swapTotal,
    swapUsed,
    rxBps: Math.round(rxBps),
    txBps: Math.round(txBps),
    mounts,
    blockDevices,
    processes,
    cpuHistory: [...session.cpuHistory],
    memHistory: [...session.memHistory]
  };
}

class SSHManager extends EventEmitter {
  constructor(logFilePath) {
    super();
    this.sessions = new Map();
    this.logFilePath = logFilePath;
    this.recentLogs = [];
  }

  appendLog(level, hostId, hostLabel, message) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      hostId: hostId || 'system',
      hostLabel: hostLabel || 'system',
      message
    };
    this.recentLogs.push(entry);
    if (this.recentLogs.length > 250) this.recentLogs.shift();
    this.emit('log', entry);
    if (this.logFilePath) {
      const line = `[${entry.ts}] [${level.toUpperCase()}] [${entry.hostLabel}] ${message}\n`;
      fs.appendFile(this.logFilePath, line, () => {});
    }
  }

  getRecentLogs() {
    return [...this.recentLogs];
  }

  getOrCreateSession(hostConfig) {
    let session = this.sessions.get(hostConfig.id);
    if (!session) {
      session = {
        id: hostConfig.id,
        config: { ...hostConfig },
        status: 'disconnected',
        lastError: null,
        connectedAt: null,
        latencyMs: null,
        client: null,
        pty: null,
        ptyBuffer: '',
        sftp: null,
        sftpPromise: null,
        telemetry: null,
        prevCpuTicks: null,
        prevNet: null,
        cpuHistory: [],
        memHistory: [],
        pollTimer: null,
        pollInFlight: false
      };
      this.sessions.set(hostConfig.id, session);
    } else {
      session.config = { ...hostConfig };
    }
    return session;
  }

  getPublicState(hostId) {
    const s = this.sessions.get(hostId);
    if (!s) {
      return {
        id: hostId,
        status: 'disconnected',
        lastError: null,
        connectedAt: null,
        latencyMs: null,
        telemetry: null,
        hasShell: false
      };
    }
    return {
      id: s.id,
      status: s.status,
      lastError: s.lastError,
      connectedAt: s.connectedAt,
      latencyMs: s.latencyMs,
      telemetry: s.telemetry,
      hasShell: Boolean(s.pty)
    };
  }

  getAllStates(hosts) {
    const out = {};
    for (const h of hosts) {
      out[h.id] = this.getPublicState(h.id);
    }
    return out;
  }

  emitStatus(session) {
    this.emit('status', this.getPublicState(session.id));
  }

  async connect(hostConfig) {
    const session = this.getOrCreateSession(hostConfig);
    if (session.status === 'connected' || session.status === 'connecting') {
      return this.getPublicState(session.id);
    }

    this.cleanupConnection(session, false);
    session.status = 'connecting';
    session.lastError = null;
    this.emitStatus(session);

    const targetLabel = `${hostConfig.name} (${hostConfig.username}@${hostConfig.host})`;
    this.appendLog('info', hostConfig.id, hostConfig.name, `Connecting to ${hostConfig.username}@${hostConfig.host}:${hostConfig.port || 22}`);

    let privateKey;
    try {
      if (!hostConfig.privateKeyPath) {
        throw new Error('Private key path is not configured');
      }
      if (!fs.existsSync(hostConfig.privateKeyPath)) {
        throw new Error(`Private key file not found: ${hostConfig.privateKeyPath}`);
      }
      privateKey = fs.readFileSync(hostConfig.privateKeyPath);
    } catch (err) {
      session.status = 'error';
      session.lastError = err.message;
      this.emitStatus(session);
      this.appendLog('error', hostConfig.id, hostConfig.name, `Key error: ${err.message}`);
      return this.getPublicState(session.id);
    }

    const startTime = Date.now();
    const client = new Client();
    session.client = client;

    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve(this.getPublicState(session.id));
        }
      };

      client.on('ready', () => {
        if (session.client !== client) return;
        session.status = 'connected';
        session.connectedAt = new Date().toISOString();
        session.latencyMs = Date.now() - startTime;
        session.lastError = null;
        this.emitStatus(session);
        this.appendLog('success', hostConfig.id, hostConfig.name, `Connected to ${targetLabel} in ${session.latencyMs}ms`);
        this.startTelemetryPolling(session);
        finish();
      });

      client.on('error', (err) => {
        if (session.client !== client) return;
        const msg = err && err.message ? err.message : String(err);
        session.status = 'error';
        session.lastError = msg;
        this.cleanupConnection(session, false);
        this.emitStatus(session);
        this.appendLog('error', hostConfig.id, hostConfig.name, `SSH error: ${msg}`);
        finish();
      });

      client.on('close', () => {
        if (session.client !== client) return;
        const wasConnected = session.status === 'connected';
        this.cleanupConnection(session, false);
        if (session.status !== 'error') {
          session.status = 'disconnected';
        }
        this.emitStatus(session);
        if (wasConnected) {
          this.appendLog('warn', hostConfig.id, hostConfig.name, `Disconnected from ${hostConfig.host}`);
        }
        finish();
      });

      try {
        client.connect({
          host: hostConfig.host,
          port: Number(hostConfig.port) || 22,
          username: hostConfig.username,
          privateKey,
          passphrase: hostConfig.passphrase || undefined,
          readyTimeout: 15000,
          keepaliveInterval: 10000,
          keepaliveCountMax: 3
        });
      } catch (err) {
        session.status = 'error';
        session.lastError = err.message;
        this.cleanupConnection(session, false);
        this.emitStatus(session);
        this.appendLog('error', hostConfig.id, hostConfig.name, `Connection init failed: ${err.message}`);
        finish();
      }
    });
  }

  cleanupConnection(session, resetStatus = true) {
    if (session.pollTimer) {
      clearInterval(session.pollTimer);
      session.pollTimer = null;
    }
    session.pollInFlight = false;
    if (session.pty) {
      try { session.pty.end(); } catch {}
      session.pty = null;
    }
    if (session.sftp) {
      try { session.sftp.end(); } catch {}
      session.sftp = null;
    }
    session.sftpPromise = null;
    if (session.client) {
      const c = session.client;
      session.client = null;
      try { c.end(); } catch {}
    }
    session.prevCpuTicks = null;
    session.prevNet = null;
    if (resetStatus) {
      session.status = 'disconnected';
      session.connectedAt = null;
      session.latencyMs = null;
    }
  }

  disconnect(hostId) {
    const session = this.sessions.get(hostId);
    if (!session) return { ok: true };
    const name = session.config.name;
    this.cleanupConnection(session, true);
    session.lastError = null;
    this.emitStatus(session);
    this.appendLog('info', hostId, name, 'Disconnected by user');
    return this.getPublicState(hostId);
  }

  disconnectAll() {
    for (const hostId of this.sessions.keys()) {
      this.disconnect(hostId);
    }
  }

  startTelemetryPolling(session) {
    const run = () => {
      if (session.status !== 'connected' || !session.client || session.pollInFlight) return;
      session.pollInFlight = true;
      const t0 = Date.now();
      session.client.exec(TELEMETRY_CMD, (err, stream) => {
        if (err) {
          session.pollInFlight = false;
          return;
        }
        let stdout = '';
        stream.on('data', (chunk) => {
          stdout += chunk.toString('utf8');
        });
        stream.stderr.on('data', () => {});
        stream.on('close', () => {
          session.pollInFlight = false;
          if (session.status !== 'connected') return;
          const rttMs = Date.now() - t0;
          session.latencyMs = rttMs;
          try {
            const parsed = parseTelemetry(stdout, session, rttMs);
            session.telemetry = parsed;
            this.emit('telemetry', { id: session.id, telemetry: parsed, latencyMs: rttMs });
          } catch (parseErr) {
            this.appendLog('warn', session.id, session.config.name, `Telemetry parse warning: ${parseErr.message}`);
          }
        });
      });
    };

    run();
    // Run a quick second sample 1.2s later so CPU delta is populated immediately
    setTimeout(() => run(), 1200);
    session.pollTimer = setInterval(run, 3000);
  }

  async openShell(hostId, cols = 100, rows = 28) {
    const session = this.sessions.get(hostId);
    if (!session || session.status !== 'connected' || !session.client) {
      throw new Error('Node is not connected');
    }

    if (session.pty) {
      try {
        session.pty.setWindow(rows, cols, 0, 0);
      } catch {}
      return { ok: true, replay: session.ptyBuffer };
    }

    return new Promise((resolve, reject) => {
      session.client.shell(
        { term: 'xterm-256color', cols: Math.max(20, cols), rows: Math.max(8, rows) },
        (err, stream) => {
          if (err) {
            reject(err);
            return;
          }
          session.pty = stream;
          session.ptyBuffer = '';
          this.emitStatus(session);

          stream.on('data', (chunk) => {
            const text = chunk.toString('utf8');
            session.ptyBuffer += text;
            if (session.ptyBuffer.length > MAX_PTY_BUFFER) {
              session.ptyBuffer = session.ptyBuffer.slice(-MAX_PTY_BUFFER);
            }
            this.emit('pty-data', { id: hostId, data: text });
          });

          stream.on('close', () => {
            if (session.pty === stream) {
              session.pty = null;
              this.emitStatus(session);
              this.emit('pty-exit', { id: hostId });
            }
          });

          resolve({ ok: true, replay: '' });
        }
      );
    });
  }

  writeShell(hostId, data) {
    const session = this.sessions.get(hostId);
    if (session && session.pty) {
      session.pty.write(data);
      return true;
    }
    return false;
  }

  resizeShell(hostId, cols, rows) {
    const session = this.sessions.get(hostId);
    if (session && session.pty) {
      try {
        session.pty.setWindow(Math.max(4, rows), Math.max(10, cols), 0, 0);
      } catch {}
    }
  }

  async restartShell(hostId, cols = 100, rows = 28) {
    const session = this.sessions.get(hostId);
    if (!session || session.status !== 'connected') {
      throw new Error('Node is not connected');
    }
    if (session.pty) {
      try { session.pty.end(); } catch {}
      session.pty = null;
      session.ptyBuffer = '';
    }
    return this.openShell(hostId, cols, rows);
  }

  getSftp(session) {
    if (session.sftp) return Promise.resolve(session.sftp);
    if (session.sftpPromise) return session.sftpPromise;
    if (!session.client || session.status !== 'connected') {
      return Promise.reject(new Error('Node is not connected'));
    }
    session.sftpPromise = new Promise((resolve, reject) => {
      session.client.sftp((err, sftp) => {
        session.sftpPromise = null;
        if (err) {
          reject(err);
          return;
        }
        session.sftp = sftp;
        sftp.on('close', () => {
          if (session.sftp === sftp) session.sftp = null;
        });
        resolve(sftp);
      });
    });
    return session.sftpPromise;
  }

  async listDir(hostId, requestedPath) {
    const session = this.sessions.get(hostId);
    if (!session || session.status !== 'connected') {
      throw new Error('Node is not connected');
    }
    const sftp = await this.getSftp(session);
    const targetPath = await new Promise((resolve, reject) => {
      const p = (!requestedPath || requestedPath === '~') ? '.' : requestedPath;
      sftp.realpath(p, (err, absPath) => {
        if (err) resolve(requestedPath || '/');
        else resolve(absPath);
      });
    });

    const list = await new Promise((resolve, reject) => {
      sftp.readdir(targetPath, (err, entries) => {
        if (err) reject(err);
        else resolve(entries || []);
      });
    });

    const items = list.map((entry) => {
      const mode = entry.attrs ? entry.attrs.mode : 0;
      const typeBits = mode & 0o170000;
      const isDir = typeBits === 0o040000;
      const isSymlink = typeBits === 0o120000;
      const fullPath = targetPath === '/'
        ? `/${entry.filename}`
        : `${targetPath.replace(/\/+$/, '')}/${entry.filename}`;
      return {
        name: entry.filename,
        path: fullPath,
        isDir,
        isSymlink,
        size: entry.attrs ? entry.attrs.size : 0,
        mtime: entry.attrs ? entry.attrs.mtime * 1000 : 0,
        permissions: formatPermissions(mode)
      };
    });

    items.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return { path: targetPath, items };
  }

  async readFile(hostId, remotePath, maxBytes = 262144) {
    const session = this.sessions.get(hostId);
    if (!session || session.status !== 'connected') {
      throw new Error('Node is not connected');
    }
    const sftp = await this.getSftp(session);

    const stats = await new Promise((resolve, reject) => {
      sftp.stat(remotePath, (err, st) => (err ? reject(err) : resolve(st)));
    });

    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let truncated = stats.size > maxBytes;
      let settled = false;

      const streamOpts = stats.size > 0
        ? { start: 0, end: Math.min(stats.size, maxBytes) - 1 }
        : {};
      const stream = sftp.createReadStream(remotePath, streamOpts);

      const finish = () => {
        if (settled) return;
        settled = true;
        const buf = Buffer.concat(chunks, total);
        let isBinary = false;
        const sampleLen = Math.min(buf.length, 4096);
        for (let i = 0; i < sampleLen; i++) {
          if (buf[i] === 0) {
            isBinary = true;
            break;
          }
        }
        resolve({
          path: remotePath,
          size: stats.size || total,
          truncated,
          isBinary,
          content: isBinary ? '' : buf.toString('utf8')
        });
      };

      stream.on('data', (chunk) => {
        const remaining = maxBytes - total;
        if (remaining <= 0) {
          truncated = true;
          stream.destroy();
          finish();
          return;
        }
        if (chunk.length > remaining) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
          truncated = true;
          stream.destroy();
          finish();
          return;
        }
        chunks.push(chunk);
        total += chunk.length;
      });
      stream.on('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      stream.on('end', finish);
      stream.on('close', finish);
    });
  }

  async downloadFile(hostId, remotePath, localPath) {
    const session = this.sessions.get(hostId);
    if (!session || session.status !== 'connected') {
      throw new Error('Node is not connected');
    }
    const sftp = await this.getSftp(session);
    return new Promise((resolve, reject) => {
      sftp.fastGet(remotePath, localPath, (err) => {
        if (err) reject(err);
        else resolve({ ok: true, localPath });
      });
    });
  }
}

module.exports = { SSHManager };
