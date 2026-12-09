const fs = require('fs');
const path = require('path');

function sanitizeSegment(str) {
  return String(str || 'node').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'node';
}

function formatStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

function listBackupArchives(backupDir) {
  if (!backupDir || !fs.existsSync(backupDir)) return [];
  const entries = fs.readdirSync(backupDir, { withFileTypes: true });
  const archives = [];
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.tar.gz')) continue;
    const fullPath = path.join(backupDir, e.name);
    const st = fs.statSync(fullPath);
    const metaPath = fullPath.replace(/\.tar\.gz$/, '.meta.json');
    let meta = null;
    if (fs.existsSync(metaPath)) {
      try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch {}
    }
    archives.push({
      fileName: e.name,
      fullPath,
      size: st.size,
      mtime: st.mtime.toISOString(),
      nodeName: meta ? meta.nodeName : e.name,
      remotePaths: meta ? meta.remotePaths : [],
      reason: meta ? meta.reason : 'manual'
    });
  }
  archives.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return archives.slice(0, 40);
}

async function runNodeBackup(sshManager, hostConfig, options = {}) {
  const backupDir = options.backupLocalDir;
  if (!backupDir) throw new Error('Local backup directory is not configured.');

  const rawPaths = Array.isArray(options.remotePaths)
    ? options.remotePaths
    : String(options.remotePaths || '/home/cc')
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);

  if (!rawPaths.length) {
    throw new Error('At least one remote path is required for backup.');
  }

  fs.mkdirSync(backupDir, { recursive: true });

  // Ensure SSH connection
  let session = sshManager.sessions.get(hostConfig.id);
  const wasDisconnected = !session || session.status !== 'connected';
  if (wasDisconnected) {
    const st = await sshManager.connect(hostConfig);
    if (st.status !== 'connected') {
      throw new Error(`SSH connect failed before backup: ${st.lastError || 'unknown error'}`);
    }
    session = sshManager.sessions.get(hostConfig.id);
  }

  if (!session || !session.client) {
    throw new Error('Active SSH client unavailable.');
  }

  const stamp = formatStamp();
  const safeNode = sanitizeSegment(hostConfig.name);
  const fileName = `${stamp}_${safeNode}.tar.gz`;
  const localTarPath = path.join(backupDir, fileName);
  const metaPath = path.join(backupDir, `${stamp}_${safeNode}.meta.json`);

  // Exclude bulky caches/keys noise by default while keeping user data intact
  const quotedPaths = rawPaths.map(shellQuote).join(' ');
  const tarCmd = `tar --ignore-failed-read --warning=no-file-changed --exclude='.cache' --exclude='*/node_modules' --exclude='*/__pycache__' -czf - ${quotedPaths}`;

  sshManager.appendLog('info', hostConfig.id, hostConfig.name, `Starting backup (${options.reason || 'manual'}): ${rawPaths.join(', ')}`);

  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    session.client.exec(tarCmd, (err, stream) => {
      if (err) {
        sshManager.appendLog('error', hostConfig.id, hostConfig.name, `Backup exec error: ${err.message}`);
        reject(err);
        return;
      }

      const outStream = fs.createWriteStream(localTarPath);
      let bytesWritten = 0;
      let stderrBuf = '';
      let streamErr = null;

      stream.on('data', (chunk) => {
        bytesWritten += chunk.length;
        if (!outStream.write(chunk)) {
          stream.pause();
          outStream.once('drain', () => stream.resume());
        }
      });

      stream.stderr.on('data', (chunk) => {
        if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
      });

      outStream.on('error', (writeErr) => {
        streamErr = writeErr;
        try { stream.destroy(); } catch {}
      });

      stream.on('close', (code) => {
        outStream.end(() => {
          const durationMs = Date.now() - startedAt;
          if (streamErr) {
            try { fs.unlinkSync(localTarPath); } catch {}
            sshManager.appendLog('error', hostConfig.id, hostConfig.name, `Backup write failed: ${streamErr.message}`);
            reject(streamErr);
            return;
          }

          // GNU tar exit code 1 means "some files differed while reading" (non-fatal warning)
          if (code !== 0 && code !== 1 && bytesWritten < 64) {
            try { fs.unlinkSync(localTarPath); } catch {}
            const msg = `tar failed (exit ${code}): ${stderrBuf.trim() || 'no data captured'}`;
            sshManager.appendLog('error', hostConfig.id, hostConfig.name, msg);
            reject(new Error(msg));
            return;
          }

          const meta = {
            nodeId: hostConfig.id,
            nodeName: hostConfig.name,
            host: hostConfig.host,
            remotePaths: rawPaths,
            fileName,
            fullPath: localTarPath,
            bytes: bytesWritten,
            durationMs,
            tarExitCode: code,
            warnings: stderrBuf.trim().slice(0, 600),
            reason: options.reason || 'manual',
            createdAt: new Date().toISOString()
          };
          try {
            fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), 'utf8');
          } catch {}

          sshManager.appendLog(
            'success',
            hostConfig.id,
            hostConfig.name,
            `Backup saved: ${fileName} (${(bytesWritten / 1048576).toFixed(2)} MB in ${(durationMs / 1000).toFixed(1)}s)`
          );
          resolve(meta);
        });
      });
    });
  });
}

module.exports = { runNodeBackup, listBackupArchives };
