(() => {
  'use strict';

  const api = window.sshDeck;
  const TerminalCtor = window.Terminal;
  const FitAddonCtor = window.FitAddon && window.FitAddon.FitAddon;

  const TERM_THEMES = {
    dark: {
      background: '#0C0F14',
      foreground: '#E4E8F0',
      cursor: '#4C82F7',
      cursorAccent: '#0C0F14',
      selectionBackground: 'rgba(76, 130, 247, 0.34)',
      black: '#1B202A',
      red: '#EF4444',
      green: '#22C55E',
      yellow: '#EAB308',
      blue: '#4C82F7',
      magenta: '#C084FC',
      cyan: '#38BDF8',
      white: '#D6DBE5',
      brightBlack: '#647084',
      brightRed: '#F87171',
      brightGreen: '#4ADE80',
      brightYellow: '#FACC15',
      brightBlue: '#60A5FA',
      brightMagenta: '#D8B4FE',
      brightCyan: '#67E8F9',
      brightWhite: '#F8FAFC'
    },
    light: {
      background: '#FAFBFD',
      foreground: '#141923',
      cursor: '#1D5FD6',
      cursorAccent: '#FAFBFD',
      selectionBackground: 'rgba(29, 95, 214, 0.22)',
      black: '#1E2430',
      red: '#C81E1E',
      green: '#15803D',
      yellow: '#A16207',
      blue: '#1D5FD6',
      magenta: '#7E22CE',
      cyan: '#0369A1',
      white: '#D5DCE6',
      brightBlack: '#647084',
      brightRed: '#DC2626',
      brightGreen: '#16A34A',
      brightYellow: '#CA8A04',
      brightBlue: '#2563EB',
      brightMagenta: '#9333EA',
      brightCyan: '#0284C7',
      brightWhite: '#FFFFFF'
    }
  };

  const state = {
    hosts: [],
    connStates: {},
    windows: new Map(), // hostId -> winRec
    nodeCards: new Map(), // hostId -> cardEl
    focusedHostId: null,
    topZ: 10,
    theme: localStorage.getItem('sshdeck-theme') || 'dark',
    viewMode: localStorage.getItem('sshdeck-view-mode') || 'grid',
    gridCols: localStorage.getItem('sshdeck-grid-cols') || 'auto',
    searchQuery: '',
    logs: [],
    chameleon: {
      configured: false,
      snapshot: null,
      error: null,
      config: null,
      activeTab: 'leases',
      calNodeType: 'storage_nvme',
      calDays: 7
    },
    backups: [],
    backupBusy: new Set()
  };

  // DOM refs
  const el = {
    nodeRail: document.getElementById('nodeRail'),
    nodeList: document.getElementById('nodeList'),
    nodeSearch: document.getElementById('nodeSearch'),
    workspace: document.getElementById('workspace'),
    emptyState: document.getElementById('emptyState'),
    clusterSummaryBadge: document.getElementById('clusterSummaryBadge'),
    dockWindows: document.getElementById('dockWindows'),
    dockStats: document.getElementById('dockStats'),
    logDrawer: document.getElementById('logDrawer'),
    logEntries: document.getElementById('logEntries'),
    logCountBadge: document.getElementById('logCountBadge'),
    logFilePathLabel: document.getElementById('logFilePathLabel'),
    themeLabel: document.getElementById('themeLabel'),
    btnModeGrid: document.getElementById('btnModeGrid'),
    btnModeFloat: document.getElementById('btnModeFloat'),
    gridColsGroup: document.getElementById('gridColsGroup'),
    floatToolsGroup: document.getElementById('floatToolsGroup'),
    broadcastBar: document.getElementById('broadcastBar'),
    broadcastInput: document.getElementById('broadcastInput'),
    // Chameleon Lease Guard panel
    chameleonBadge: document.getElementById('chameleonBadge'),
    chameleonBackdrop: document.getElementById('chameleonBackdrop'),
    chameleonProjectLabel: document.getElementById('chameleonProjectLabel'),
    chameleonErrorBanner: document.getElementById('chameleonErrorBanner'),
    leaseSummaryStrip: document.getElementById('leaseSummaryStrip'),
    leasesTableWrap: document.getElementById('leasesTableWrap'),
    calNodeType: document.getElementById('calNodeType'),
    calDays: document.getElementById('calDays'),
    calGridWrap: document.getElementById('calGridWrap'),
    instancesTableWrap: document.getElementById('instancesTableWrap'),
    chameleonSettingsForm: document.getElementById('chameleonSettingsForm'),
    cfgAuthUrl: document.getElementById('cfgAuthUrl'),
    cfgCredId: document.getElementById('cfgCredId'),
    cfgCredSecret: document.getElementById('cfgCredSecret'),
    cfgDefaultUser: document.getElementById('cfgDefaultUser'),
    cfgPollSec: document.getElementById('cfgPollSec'),
    cfgDefaultKey: document.getElementById('cfgDefaultKey'),
    cfgNotifyEnabled: document.getElementById('cfgNotifyEnabled'),
    cfgAutoExtend: document.getElementById('cfgAutoExtend'),
    cfgAutoBackup: document.getElementById('cfgAutoBackup'),
    cfgRemotePaths: document.getElementById('cfgRemotePaths'),
    cfgBackupDir: document.getElementById('cfgBackupDir'),
    cfgTestResult: document.getElementById('cfgTestResult'),
    backupStatusLine: document.getElementById('backupStatusLine'),
    backupListWrap: document.getElementById('backupListWrap'),
    // Modal
    hostModalBackdrop: document.getElementById('hostModalBackdrop'),
    hostModalTitle: document.getElementById('hostModalTitle'),
    hostForm: document.getElementById('hostForm'),
    fieldId: document.getElementById('fieldId'),
    fieldName: document.getElementById('fieldName'),
    fieldHost: document.getElementById('fieldHost'),
    fieldPort: document.getElementById('fieldPort'),
    fieldUser: document.getElementById('fieldUser'),
    fieldGroup: document.getElementById('fieldGroup'),
    fieldKey: document.getElementById('fieldKey'),
    btnDeleteHost: document.getElementById('btnDeleteHost')
  };

  // Helpers
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    let val = bytes;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
  }

  function formatUptime(sec) {
    if (!sec || sec <= 0) return '—';
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function formatRemaining(ms) {
    if (ms == null || Number.isNaN(ms)) return '—';
    if (ms <= 0) return 'expired';
    const totalMin = Math.floor(ms / 60000);
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function formatLocalDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
  }

  function normalizeName(str) {
    return String(str || '').trim().replace(/\.+$/, '').toLowerCase();
  }

  function findLeaseForHost(host) {
    const snap = state.chameleon.snapshot;
    if (!snap || !Array.isArray(snap.leases) || !host) return null;
    const normHost = normalizeName(host.name);
    let found = snap.leases.find((l) => l.status === 'ACTIVE' && normalizeName(l.name) === normHost);
    if (found) return found;
    found = snap.leases.find((l) => normalizeName(l.name) === normHost);
    if (found) return found;
    const inst = (snap.instances || []).find((i) => i.floatingIp === host.host);
    if (inst) {
      return snap.leases.find((l) => normalizeName(l.name) === normalizeName(inst.name)) || null;
    }
    return null;
  }

  function getHost(hostId) {
    return state.hosts.find((h) => h.id === hostId);
  }

  function getConn(hostId) {
    return state.connStates[hostId] || {
      id: hostId,
      status: 'disconnected',
      lastError: null,
      latencyMs: null,
      telemetry: null,
      hasShell: false
    };
  }

  // Theme management
  function applyTheme(theme) {
    state.theme = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = state.theme;
    localStorage.setItem('sshdeck-theme', state.theme);
    el.themeLabel.textContent = state.theme === 'dark' ? 'Light' : 'Dark';
    api.ui.setTheme(state.theme);

    for (const winRec of state.windows.values()) {
      if (winRec.term) {
        winRec.term.options.theme = TERM_THEMES[state.theme];
      }
    }
  }

  // Workspace View Mode (Fixed Grid vs Floating)
  function updateGridMetrics() {
    if (state.viewMode !== 'grid') {
      el.workspace.classList.remove('grid-has-max');
      return;
    }
    const visible = Array.from(state.windows.values()).filter((w) => !w.minimized);
    const hasMax = visible.some((w) => w.maximized);
    el.workspace.classList.toggle('grid-has-max', hasMax);

    let cols = 2;
    if (state.gridCols === '1' || state.gridCols === '2' || state.gridCols === '3') {
      cols = Number(state.gridCols);
    } else {
      const wsW = el.workspace.getBoundingClientRect().width || 1100;
      const maxFit = Math.max(1, Math.floor((wsW - 8) / 320));
      const n = visible.length;
      if (n <= 1) cols = 1;
      else if (n <= 4) cols = Math.min(2, maxFit);
      else cols = Math.min(3, maxFit);
    }
    el.workspace.style.setProperty('--grid-cols', String(cols));
  }

  function applyViewMode(mode) {
    state.viewMode = mode === 'floating' ? 'floating' : 'grid';
    localStorage.setItem('sshdeck-view-mode', state.viewMode);

    const isGrid = state.viewMode === 'grid';
    el.workspace.classList.toggle('mode-grid', isGrid);
    el.workspace.classList.toggle('mode-floating', !isGrid);
    el.btnModeGrid.classList.toggle('active', isGrid);
    el.btnModeFloat.classList.toggle('active', !isGrid);
    el.gridColsGroup.classList.toggle('hidden', !isGrid);
    el.floatToolsGroup.classList.toggle('hidden', isGrid);

    if (isGrid) {
      updateGridMetrics();
    } else {
      el.workspace.classList.remove('grid-has-max');
      clampAllFloatingWindows();
    }
    fitAllTerminals();
  }

  function applyGridCols(cols) {
    state.gridCols = cols;
    localStorage.setItem('sshdeck-grid-cols', cols);
    el.gridColsGroup.querySelectorAll('[data-grid-cols]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.gridCols === cols);
    });
    updateGridMetrics();
    fitAllTerminals();
  }

  function fitAllTerminals() {
    for (const winRec of state.windows.values()) {
      scheduleFit(winRec);
    }
  }

  function clampAllFloatingWindows() {
    if (state.viewMode !== 'floating') return;
    const ws = el.workspace.getBoundingClientRect();
    if (ws.width < 100 || ws.height < 100) return;
    for (const winRec of state.windows.values()) {
      if (winRec.maximized) continue;
      const w = Math.min(winRec.rect.w, Math.max(340, ws.width - 16));
      const h = Math.min(winRec.rect.h, Math.max(240, ws.height - 16));
      const x = Math.max(4, Math.min(ws.width - Math.min(w, 180), winRec.rect.x));
      const y = Math.max(4, Math.min(ws.height - 48, winRec.rect.y));
      applyWindowRect(winRec, { x, y, w, h });
    }
  }

  // Cluster summary & In-place Sidebar rendering (zero click flicker)
  function updateClusterBadge() {
    const total = state.hosts.length;
    let online = 0;
    for (const h of state.hosts) {
      if (getConn(h.id).status === 'connected') online++;
    }
    el.clusterSummaryBadge.textContent = `${online} / ${total} ONLINE`;
    el.clusterSummaryBadge.classList.toggle('has-online', online > 0);
  }

  function patchNodeCard(hostId) {
    const card = state.nodeCards.get(hostId);
    const host = getHost(hostId);
    if (!card || !host) return;
    const conn = getConn(hostId);
    const hasWin = state.windows.has(hostId);
    const t = conn.telemetry;

    card.classList.toggle('has-window', hasWin);

    const dot = card.querySelector('[data-c="dot"]');
    const rtt = card.querySelector('[data-c="rtt"]');
    const internalIpEl = card.querySelector('[data-c="internal-ip"]');
    const metricsEl = card.querySelector('[data-c="metrics"]');
    const cpuVal = card.querySelector('[data-c="cpu-val"]');
    const cpuBar = card.querySelector('[data-c="cpu-bar"]');
    const memVal = card.querySelector('[data-c="mem-val"]');
    const memBar = card.querySelector('[data-c="mem-bar"]');
    const errEl = card.querySelector('[data-c="error"]');
    const leaseEl = card.querySelector('[data-c="lease"]');
    const toggleBtn = card.querySelector('[data-action="toggle-conn"]');
    const openBtn = card.querySelector('[data-action="open-win"]');
    const backupBtn = card.querySelector('[data-action="backup"]');

    dot.className = `status-dot ${conn.status}`;
    rtt.textContent = conn.status === 'connected' && conn.latencyMs != null
      ? `${conn.latencyMs} ms`
      : conn.status === 'connecting'
        ? 'connecting...'
        : conn.status === 'error'
          ? 'error'
          : 'offline';

    internalIpEl.textContent = t && t.internalIps && t.internalIps[0] ? t.internalIps[0] : '';

    if (conn.status === 'connected' && t) {
      metricsEl.classList.remove('hidden');
      cpuVal.textContent = `${t.cpuPercent.toFixed(0)}%`;
      cpuBar.style.width = `${Math.min(100, t.cpuPercent)}%`;
      memVal.textContent = `${t.memPercent.toFixed(0)}%`;
      memBar.style.width = `${Math.min(100, t.memPercent)}%`;
    } else {
      metricsEl.classList.add('hidden');
    }

    const matchedLease = findLeaseForHost(host);
    if (matchedLease && leaseEl) {
      const remMs = matchedLease.endMs - Date.now();
      const remHrs = remMs / 3600000;
      const cls = matchedLease.status === 'ERROR' || remHrs <= 6
        ? 'crit'
        : remHrs <= 48
          ? 'warn'
          : '';
      leaseEl.className = `node-lease-bar${cls ? ` ${cls}` : ''}`;
      const rightTag = matchedLease.blockedAfter
        ? '<span class="queue-tag">QUEUED BEHIND</span>'
        : matchedLease.inExtendWindow
          ? '<span class="queue-tag open">EXTEND OPEN</span>'
          : `<span class="mono-dim">${escapeHtml(matchedLease.status)}</span>`;
      leaseEl.innerHTML = `<span>Lease ${escapeHtml(formatRemaining(remMs))}</span>${rightTag}`;
    } else if (leaseEl) {
      leaseEl.className = 'node-lease-bar hidden';
    }

    if (conn.status === 'error' && conn.lastError) {
      errEl.textContent = conn.lastError;
      errEl.classList.remove('hidden');
    } else {
      errEl.textContent = '';
      errEl.classList.add('hidden');
    }

    toggleBtn.textContent = conn.status === 'connected'
      ? 'Disconnect'
      : conn.status === 'connecting'
        ? 'Connecting...'
        : 'Connect';

    openBtn.textContent = hasWin ? 'Focus' : 'Window';
    openBtn.classList.toggle('btn-primary', hasWin);

    if (backupBtn) {
      const busy = state.backupBusy.has(hostId);
      backupBtn.textContent = busy ? 'Saving...' : 'Backup';
      backupBtn.disabled = busy;
    }
  }

  function renderNodeList() {
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.hosts.filter((h) => {
      if (!q) return true;
      return (
        h.name.toLowerCase().includes(q) ||
        h.host.toLowerCase().includes(q) ||
        (h.group || '').toLowerCase().includes(q)
      );
    });

    el.nodeList.innerHTML = '';
    state.nodeCards.clear();

    for (const host of filtered) {
      const card = document.createElement('div');
      card.className = 'node-card';
      card.dataset.hostId = host.id;

      card.innerHTML = `
        <div class="node-card-top">
          <div class="node-title-wrap">
            <span class="status-dot" data-c="dot"></span>
            <span class="node-name" title="${escapeHtml(host.name)}">${escapeHtml(host.name)}</span>
          </div>
          <span class="node-rtt" data-c="rtt"></span>
        </div>
        <div class="node-sub">
          <span>${escapeHtml(host.username)}@${escapeHtml(host.host)}</span>
          <span data-c="internal-ip"></span>
        </div>
        <div class="node-metrics-mini hidden" data-c="metrics">
          <div>
            <div class="mini-meter-label"><span>CPU</span><span data-c="cpu-val">0%</span></div>
            <div class="mini-bar-track"><div class="mini-bar-fill" data-c="cpu-bar" style="width:0%"></div></div>
          </div>
          <div>
            <div class="mini-meter-label"><span>MEM</span><span data-c="mem-val">0%</span></div>
            <div class="mini-bar-track"><div class="mini-bar-fill mem" data-c="mem-bar" style="width:0%"></div></div>
          </div>
        </div>
        <div class="node-lease-bar hidden" data-c="lease"></div>
        <div class="node-error-msg hidden" data-c="error"></div>
        <div class="node-card-actions">
          <button class="btn btn-sm" data-action="toggle-conn">Connect</button>
          <button class="btn btn-sm" data-action="open-win">Window</button>
          <button class="btn btn-sm" data-action="backup" title="Backup remote paths via tar/SSH">Backup</button>
          <button class="btn btn-sm btn-quiet" data-action="edit" style="margin-left:auto;">Edit</button>
        </div>
      `;

      card.addEventListener('click', (ev) => {
        const btn = ev.target.closest('button[data-action]');
        if (btn) {
          ev.stopPropagation();
          const action = btn.dataset.action;
          const liveConn = getConn(host.id);
          if (action === 'toggle-conn') {
            if (liveConn.status === 'connected' || liveConn.status === 'connecting') {
              api.ssh.disconnect(host.id);
            } else {
              api.ssh.connect(host.id);
            }
          } else if (action === 'open-win') {
            openNodeWindow(host.id, { autoConnect: true });
          } else if (action === 'backup') {
            triggerNodeBackup(host.id);
          } else if (action === 'edit') {
            openHostModal(getHost(host.id));
          }
          return;
        }
        openNodeWindow(host.id, { autoConnect: true });
      });

      el.nodeList.appendChild(card);
      state.nodeCards.set(host.id, card);
      patchNodeCard(host.id);
    }

    updateClusterBadge();
  }

  // Dock & Empty State
  function updateWorkspaceChrome() {
    const visibleCount = Array.from(state.windows.values()).filter((w) => !w.minimized).length;
    el.emptyState.classList.toggle('hidden', state.windows.size > 0);
    updateGridMetrics();

    el.dockWindows.innerHTML = '';
    if (state.windows.size === 0) {
      const span = document.createElement('span');
      span.className = 'dock-placeholder';
      span.textContent = 'No open node windows';
      el.dockWindows.appendChild(span);
    } else {
      for (const [hostId, winRec] of state.windows.entries()) {
        const host = getHost(hostId);
        const conn = getConn(hostId);
        const pill = document.createElement('button');
        pill.className = `dock-pill${state.focusedHostId === hostId && !winRec.minimized ? ' focused' : ''}${winRec.minimized ? ' minimized' : ''}`;
        pill.innerHTML = `<span class="status-dot ${conn.status}"></span><span>${escapeHtml(host ? host.name : hostId)}</span>`;
        pill.addEventListener('click', () => {
          if (winRec.minimized) {
            winRec.minimized = false;
            winRec.el.classList.remove('minimized');
            focusWindow(hostId, true);
            updateGridMetrics();
            scheduleFit(winRec);
          } else if (state.focusedHostId === hostId) {
            winRec.minimized = true;
            winRec.maximized = false;
            winRec.el.classList.add('minimized');
            winRec.el.classList.remove('maximized');
            updateWorkspaceChrome();
            fitAllTerminals();
          } else {
            focusWindow(hostId, true);
          }
        });
        el.dockWindows.appendChild(pill);
      }
    }

    el.dockStats.textContent = `${visibleCount} visible / ${state.windows.size} open · ${state.viewMode === 'grid' ? 'Fixed Grid' : 'Floating'}`;
  }

  function focusWindow(hostId, focusTerm = false) {
    state.focusedHostId = hostId;
    state.topZ += 1;
    for (const [id, winRec] of state.windows.entries()) {
      const isTarget = id === hostId;
      winRec.el.classList.toggle('focused', isTarget);
      if (isTarget) {
        winRec.zIndex = state.topZ;
        winRec.el.style.zIndex = String(state.topZ);
        if (focusTerm && winRec.activeTab === 'terminal' && winRec.term) {
          setTimeout(() => winRec.term.focus(), 10);
        }
      }
    }
    updateWorkspaceChrome();
  }

  function scheduleFit(winRec) {
    if (!winRec || !winRec.fitAddon || !winRec.term) return;
    if (winRec.fitRaf) cancelAnimationFrame(winRec.fitRaf);
    winRec.fitRaf = requestAnimationFrame(() => {
      winRec.fitRaf = null;
      if (winRec.minimized || winRec.activeTab !== 'terminal') return;
      const rect = winRec.refs.termHost.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 40) return;
      try {
        winRec.fitAddon.fit();
        const cols = winRec.term.cols;
        const rows = winRec.term.rows;
        if (cols > 0 && rows > 0) {
          api.ssh.resizeShell(winRec.hostId, cols, rows);
        }
      } catch {}
    });
  }

  function computeInitialRect() {
    const ws = el.workspace.getBoundingClientRect();
    const count = state.windows.size;
    const w = Math.min(720, Math.max(460, Math.floor(ws.width * 0.54)));
    const h = Math.min(480, Math.max(340, Math.floor(ws.height * 0.64)));
    const step = 30;
    const x = Math.max(12, Math.min(ws.width - w - 12, 16 + (count % 7) * step));
    const y = Math.max(12, Math.min(ws.height - h - 12, 16 + (count % 7) * step));
    return { x, y, w, h };
  }

  function applyWindowRect(winRec, rect) {
    winRec.rect = { ...rect };
    winRec.el.style.left = `${Math.round(rect.x)}px`;
    winRec.el.style.top = `${Math.round(rect.y)}px`;
    winRec.el.style.width = `${Math.round(rect.w)}px`;
    winRec.el.style.height = `${Math.round(rect.h)}px`;
  }

  function openNodeWindow(hostId, options = {}) {
    const host = getHost(hostId);
    if (!host) return null;

    if (state.windows.has(hostId)) {
      const existing = state.windows.get(hostId);
      existing.minimized = false;
      existing.el.classList.remove('minimized');
      if (options.tab) switchWindowTab(existing, options.tab);
      focusWindow(hostId, true);
      updateGridMetrics();
      scheduleFit(existing);
      if (options.autoConnect && getConn(hostId).status === 'disconnected') {
        api.ssh.connect(hostId);
      }
      return existing;
    }

    const rect = computeInitialRect();
    const winEl = document.createElement('section');
    winEl.className = 'float-win';
    winEl.dataset.hostId = hostId;

    winEl.innerHTML = `
      <div class="win-header">
        <div class="win-header-left">
          <span class="status-dot" data-role="dot"></span>
          <span class="win-title" title="${escapeHtml(host.name)} (${escapeHtml(host.username)}@${escapeHtml(host.host)})">${escapeHtml(host.name)}</span>
          <span class="win-target">${escapeHtml(host.username)}@${escapeHtml(host.host)}</span>
          <span class="node-rtt" data-role="rtt"></span>
        </div>
        <div class="win-tabs" role="tablist">
          <button class="win-tab active" data-tab="terminal">Terminal</button>
          <button class="win-tab" data-tab="files">Files</button>
          <button class="win-tab" data-tab="telemetry">Device</button>
        </div>
        <div class="win-controls">
          <button class="win-ctrl-btn" data-wact="min" title="Minimize">&#8211;</button>
          <button class="win-ctrl-btn" data-wact="max" title="Maximize / Restore">&#9633;</button>
          <button class="win-ctrl-btn close" data-wact="close" title="Close Window">&times;</button>
        </div>
      </div>
      <div class="win-body">
        <!-- Terminal Pane -->
        <div class="win-pane active" data-pane="terminal">
          <div class="term-toolbar">
            <div class="term-snippets">
              <button class="snippet-btn" data-cmd="lsblk -o NAME,SIZE,TYPE,MODEL,MOUNTPOINT">lsblk</button>
              <button class="snippet-btn" data-cmd="df -h">df -h</button>
              <button class="snippet-btn" data-cmd="free -h">free -h</button>
              <button class="snippet-btn" data-cmd="ip -br a">ip -br a</button>
              <button class="snippet-btn" data-cmd="lscpu | head -n 16">lscpu</button>
            </div>
            <div class="term-snippets">
              <button class="snippet-btn" data-term-act="clear">Clear</button>
              <button class="snippet-btn" data-term-act="restart">New Shell</button>
            </div>
          </div>
          <div class="term-host" data-role="term-host">
            <div class="pane-overlay" data-role="term-overlay">
              <div class="mono-dim" data-role="term-overlay-msg">Not connected</div>
              <button class="btn btn-primary btn-sm" data-role="term-overlay-btn">Connect Node</button>
            </div>
          </div>
        </div>

        <!-- Files Pane (SFTP) -->
        <div class="win-pane" data-pane="files">
          <div class="files-toolbar">
            <button class="btn btn-sm" data-sftp-act="up" title="Parent directory">..</button>
            <button class="btn btn-sm" data-sftp-act="home" title="Home directory">~</button>
            <input class="path-input" data-role="sftp-path" type="text" value="~" />
            <button class="btn btn-sm" data-sftp-act="refresh">Refresh</button>
          </div>
          <div class="files-split">
            <div class="files-list-pane" data-role="sftp-list"></div>
            <div class="file-preview-pane">
              <div class="file-preview-header">
                <span class="file-preview-path" data-role="sftp-preview-path">Select a file to inspect</span>
                <button class="btn btn-sm hidden" data-role="sftp-download">Download</button>
              </div>
              <pre class="file-preview-body" data-role="sftp-preview-body">Select a file on the left to inspect its contents over SFTP.</pre>
            </div>
          </div>
        </div>

        <!-- Device / Telemetry Pane -->
        <div class="win-pane" data-pane="telemetry">
          <div class="telemetry-scroll" data-role="tele-body">
            <div class="mono-dim">Waiting for live SSH telemetry...</div>
          </div>
        </div>
      </div>
      <div class="resize-e" data-resize="e"></div>
      <div class="resize-s" data-resize="s"></div>
      <div class="resize-se" data-resize="se"></div>
    `;

    el.workspace.appendChild(winEl);

    const winRec = {
      hostId,
      el: winEl,
      rect,
      minimized: false,
      maximized: false,
      activeTab: options.tab || 'terminal',
      zIndex: ++state.topZ,
      term: null,
      fitAddon: null,
      resizeObserver: null,
      fitRaf: null,
      shellOpened: false,
      shellOpening: false,
      sftpPath: '~',
      sftpLoaded: false,
      selectedFile: null,
      refs: {
        dot: winEl.querySelector('[data-role="dot"]'),
        rtt: winEl.querySelector('[data-role="rtt"]'),
        termHost: winEl.querySelector('[data-role="term-host"]'),
        termOverlay: winEl.querySelector('[data-role="term-overlay"]'),
        termOverlayMsg: winEl.querySelector('[data-role="term-overlay-msg"]'),
        termOverlayBtn: winEl.querySelector('[data-role="term-overlay-btn"]'),
        sftpPath: winEl.querySelector('[data-role="sftp-path"]'),
        sftpList: winEl.querySelector('[data-role="sftp-list"]'),
        sftpPreviewPath: winEl.querySelector('[data-role="sftp-preview-path"]'),
        sftpPreviewBody: winEl.querySelector('[data-role="sftp-preview-body"]'),
        sftpDownload: winEl.querySelector('[data-role="sftp-download"]'),
        teleBody: winEl.querySelector('[data-role="tele-body"]')
      }
    };

    applyWindowRect(winRec, rect);
    state.windows.set(hostId, winRec);

    initTerminalForWindow(winRec);
    bindWindowInteractions(winRec);
    switchWindowTab(winRec, winRec.activeTab);
    updateWindowStatus(winRec);
    renderTelemetryForWindow(winRec);
    focusWindow(hostId, true);
    patchNodeCard(hostId);
    fitAllTerminals();

    const conn = getConn(hostId);
    if (conn.status === 'connected') {
      ensureShell(winRec);
    } else if (options.autoConnect && conn.status !== 'connecting') {
      api.ssh.connect(hostId);
    }

    return winRec;
  }

  function initTerminalForWindow(winRec) {
    const term = new TerminalCtor({
      cursorBlink: true,
      fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.25,
      scrollback: 5000,
      theme: TERM_THEMES[state.theme]
    });
    const fitAddon = new FitAddonCtor();
    term.loadAddon(fitAddon);
    term.open(winRec.refs.termHost);

    // Ctrl+Shift+C / V copy-paste
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type === 'keydown' && ev.ctrlKey && ev.shiftKey && ev.code === 'KeyC') {
        const sel = term.getSelection();
        if (sel) navigator.clipboard.writeText(sel).catch(() => {});
        return false;
      }
      if (ev.type === 'keydown' && ev.ctrlKey && ev.shiftKey && ev.code === 'KeyV') {
        navigator.clipboard.readText().then((txt) => {
          if (txt) api.ssh.writeShell(winRec.hostId, txt);
        }).catch(() => {});
        return false;
      }
      return true;
    });

    // Right-click copy/paste
    winRec.refs.termHost.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      const sel = term.getSelection();
      if (sel) {
        navigator.clipboard.writeText(sel).catch(() => {});
        term.clearSelection();
      } else {
        navigator.clipboard.readText().then((txt) => {
          if (txt) api.ssh.writeShell(winRec.hostId, txt);
        }).catch(() => {});
      }
    });

    term.onData((data) => {
      if (getConn(winRec.hostId).status === 'connected') {
        api.ssh.writeShell(winRec.hostId, data);
      }
    });

    const ro = new ResizeObserver(() => scheduleFit(winRec));
    ro.observe(winRec.refs.termHost);

    winRec.term = term;
    winRec.fitAddon = fitAddon;
    winRec.resizeObserver = ro;
    scheduleFit(winRec);
  }

  async function ensureShell(winRec) {
    if (!winRec || winRec.shellOpened || winRec.shellOpening) return;
    if (getConn(winRec.hostId).status !== 'connected') return;
    winRec.shellOpening = true;
    try {
      try { winRec.fitAddon.fit(); } catch {}
      const cols = winRec.term.cols || 100;
      const rows = winRec.term.rows || 28;
      const res = await api.ssh.openShell(winRec.hostId, cols, rows);
      winRec.shellOpened = true;
      winRec.refs.termOverlay.classList.add('hidden');
      if (res && res.replay) {
        winRec.term.reset();
        winRec.term.write(res.replay);
      }
      scheduleFit(winRec);
      if (state.focusedHostId === winRec.hostId && winRec.activeTab === 'terminal') {
        winRec.term.focus();
      }
    } catch (err) {
      winRec.refs.termOverlay.classList.remove('hidden');
      winRec.refs.termOverlayMsg.textContent = `Shell error: ${err.message}`;
      winRec.refs.termOverlayBtn.textContent = 'Retry Shell';
      winRec.refs.termOverlayBtn.classList.remove('hidden');
    } finally {
      winRec.shellOpening = false;
    }
  }

  function toggleMaximizeWindow(winRec) {
    const nextMax = !winRec.maximized;
    if (nextMax && state.viewMode === 'grid') {
      // Only one maximized overlay at a time in Fixed Grid
      for (const other of state.windows.values()) {
        if (other !== winRec && other.maximized) {
          other.maximized = false;
          other.el.classList.remove('maximized');
        }
      }
    }
    winRec.maximized = nextMax;
    winRec.el.classList.toggle('maximized', nextMax);
    updateGridMetrics();
    scheduleFit(winRec);
  }

  function bindWindowInteractions(winRec) {
    const winEl = winRec.el;
    const header = winEl.querySelector('.win-header');

    winEl.addEventListener('pointerdown', (ev) => {
      const insideTerm = Boolean(ev.target.closest('[data-role="term-host"]'));
      focusWindow(winRec.hostId, insideTerm);
    });

    // Tabs
    winEl.querySelectorAll('.win-tab').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        switchWindowTab(winRec, btn.dataset.tab);
      });
    });

    // Window buttons
    winEl.querySelectorAll('[data-wact]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const act = btn.dataset.wact;
        if (act === 'min') {
          winRec.minimized = true;
          winRec.maximized = false;
          winEl.classList.add('minimized');
          winEl.classList.remove('maximized');
          updateWorkspaceChrome();
          fitAllTerminals();
        } else if (act === 'max') {
          toggleMaximizeWindow(winRec);
        } else if (act === 'close') {
          closeNodeWindow(winRec.hostId);
        }
      });
    });

    // Double-click header to maximize
    header.addEventListener('dblclick', (ev) => {
      if (ev.target.closest('button')) return;
      toggleMaximizeWindow(winRec);
    });

    // Drag move (only in Floating mode)
    header.addEventListener('pointerdown', (ev) => {
      if (state.viewMode !== 'floating') return;
      if (ev.button !== 0 || ev.target.closest('button')) return;
      focusWindow(winRec.hostId, false);
      if (winRec.maximized) {
        winRec.maximized = false;
        winEl.classList.remove('maximized');
      }
      header.setPointerCapture(ev.pointerId);
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origX = winRec.rect.x;
      const origY = winRec.rect.y;

      const onMove = (moveEv) => {
        const ws = el.workspace.getBoundingClientRect();
        const nx = Math.max(0, Math.min(ws.width - 140, origX + (moveEv.clientX - startX)));
        const ny = Math.max(0, Math.min(ws.height - 40, origY + (moveEv.clientY - startY)));
        applyWindowRect(winRec, { ...winRec.rect, x: nx, y: ny });
      };
      const onUp = () => {
        header.removeEventListener('pointermove', onMove);
        header.removeEventListener('pointerup', onUp);
        header.removeEventListener('pointercancel', onUp);
      };
      header.addEventListener('pointermove', onMove);
      header.addEventListener('pointerup', onUp);
      header.addEventListener('pointercancel', onUp);
    });

    // Resize handles (only in Floating mode)
    winEl.querySelectorAll('[data-resize]').forEach((handle) => {
      handle.addEventListener('pointerdown', (ev) => {
        if (state.viewMode !== 'floating') return;
        if (ev.button !== 0) return;
        ev.stopPropagation();
        focusWindow(winRec.hostId, false);
        if (winRec.maximized) return;
        const dir = handle.dataset.resize;
        handle.setPointerCapture(ev.pointerId);
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origW = winRec.rect.w;
        const origH = winRec.rect.h;

        const onMove = (moveEv) => {
          const ws = el.workspace.getBoundingClientRect();
          let nw = origW;
          let nh = origH;
          if (dir.includes('e')) {
            nw = Math.max(340, Math.min(ws.width - winRec.rect.x - 4, origW + (moveEv.clientX - startX)));
          }
          if (dir.includes('s')) {
            nh = Math.max(240, Math.min(ws.height - winRec.rect.y - 4, origH + (moveEv.clientY - startY)));
          }
          applyWindowRect(winRec, { ...winRec.rect, w: nw, h: nh });
          scheduleFit(winRec);
        };
        const onUp = () => {
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          scheduleFit(winRec);
        };
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      });
    });

    // Terminal snippets & controls
    winEl.querySelectorAll('[data-cmd]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (getConn(winRec.hostId).status === 'connected') {
          api.ssh.writeShell(winRec.hostId, `${btn.dataset.cmd}\n`);
          winRec.term.focus();
        }
      });
    });

    winEl.querySelectorAll('[data-term-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const act = btn.dataset.termAct;
        if (act === 'clear') {
          winRec.term.clear();
          winRec.term.focus();
        } else if (act === 'restart') {
          if (getConn(winRec.hostId).status !== 'connected') {
            await api.ssh.connect(winRec.hostId);
          } else {
            winRec.term.reset();
            winRec.shellOpened = false;
            try {
              await api.ssh.restartShell(winRec.hostId, winRec.term.cols || 100, winRec.term.rows || 28);
              winRec.shellOpened = true;
              winRec.refs.termOverlay.classList.add('hidden');
              winRec.term.focus();
            } catch (err) {
              winRec.refs.termOverlay.classList.remove('hidden');
              winRec.refs.termOverlayMsg.textContent = err.message;
              winRec.refs.termOverlayBtn.textContent = 'Retry Shell';
              winRec.refs.termOverlayBtn.classList.remove('hidden');
            }
          }
        }
      });
    });

    winRec.refs.termOverlayBtn.addEventListener('click', () => {
      const conn = getConn(winRec.hostId);
      if (conn.status === 'connected') {
        winRec.shellOpened = false;
        ensureShell(winRec);
      } else {
        api.ssh.connect(winRec.hostId);
      }
    });

    // SFTP toolbar
    winEl.querySelectorAll('[data-sftp-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.sftpAct;
        if (act === 'home') loadSftpDir(winRec, '~');
        else if (act === 'refresh') loadSftpDir(winRec, winRec.sftpPath);
        else if (act === 'up') {
          const cur = winRec.sftpPath || '/';
          if (cur === '/' || cur === '~') return;
          const parent = cur.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/';
          loadSftpDir(winRec, parent);
        }
      });
    });

    winRec.refs.sftpPath.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        loadSftpDir(winRec, winRec.refs.sftpPath.value.trim() || '/');
      }
    });

    winRec.refs.sftpDownload.addEventListener('click', async () => {
      if (!winRec.selectedFile) return;
      try {
        await api.sftp.download(winRec.hostId, winRec.selectedFile.path, winRec.selectedFile.name);
      } catch (err) {
        winRec.refs.sftpPreviewBody.textContent = `Download error: ${err.message}`;
      }
    });
  }

  function switchWindowTab(winRec, tabName) {
    winRec.activeTab = tabName;
    winRec.el.querySelectorAll('.win-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    winRec.el.querySelectorAll('.win-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.dataset.pane === tabName);
    });
    if (tabName === 'terminal') {
      scheduleFit(winRec);
      setTimeout(() => winRec.term && winRec.term.focus(), 15);
    } else if (tabName === 'files') {
      if (!winRec.sftpLoaded && getConn(winRec.hostId).status === 'connected') {
        loadSftpDir(winRec, winRec.sftpPath);
      } else if (getConn(winRec.hostId).status !== 'connected') {
        winRec.refs.sftpList.innerHTML = '<div style="padding:12px;" class="mono-dim">Connect this node to browse remote files via SFTP.</div>';
      }
    } else if (tabName === 'telemetry') {
      renderTelemetryForWindow(winRec);
    }
  }

  function closeNodeWindow(hostId) {
    const winRec = state.windows.get(hostId);
    if (!winRec) return;
    if (winRec.fitRaf) cancelAnimationFrame(winRec.fitRaf);
    if (winRec.resizeObserver) {
      try { winRec.resizeObserver.disconnect(); } catch {}
    }
    if (winRec.term) {
      try { winRec.term.dispose(); } catch {}
    }
    winRec.el.remove();
    state.windows.delete(hostId);
    if (state.focusedHostId === hostId) {
      const remaining = Array.from(state.windows.keys());
      state.focusedHostId = remaining.length ? remaining[remaining.length - 1] : null;
    }
    updateWorkspaceChrome();
    patchNodeCard(hostId);
    fitAllTerminals();
  }

  function updateWindowStatus(winRec) {
    const conn = getConn(winRec.hostId);
    winRec.refs.dot.className = `status-dot ${conn.status}`;
    winRec.refs.rtt.textContent = conn.status === 'connected' && conn.latencyMs != null
      ? `${conn.latencyMs} ms`
      : conn.status;

    if (conn.status === 'connected') {
      if (!winRec.shellOpened) {
        winRec.refs.termOverlay.classList.remove('hidden');
        winRec.refs.termOverlayMsg.textContent = 'Opening interactive SSH shell...';
        winRec.refs.termOverlayBtn.textContent = 'Open Shell';
        winRec.refs.termOverlayBtn.classList.remove('hidden');
        ensureShell(winRec);
      } else {
        winRec.refs.termOverlay.classList.add('hidden');
      }
      if (winRec.activeTab === 'files' && !winRec.sftpLoaded) {
        loadSftpDir(winRec, winRec.sftpPath);
      }
    } else if (conn.status === 'connecting') {
      winRec.shellOpened = false;
      winRec.sftpLoaded = false;
      winRec.refs.termOverlay.classList.remove('hidden');
      winRec.refs.termOverlayMsg.textContent = 'Establishing SSH connection...';
      winRec.refs.termOverlayBtn.classList.add('hidden');
    } else if (conn.status === 'error') {
      winRec.shellOpened = false;
      winRec.sftpLoaded = false;
      winRec.refs.termOverlay.classList.remove('hidden');
      winRec.refs.termOverlayMsg.textContent = `Connection failed: ${conn.lastError || 'Unknown error'}`;
      winRec.refs.termOverlayBtn.textContent = 'Retry Connect';
      winRec.refs.termOverlayBtn.classList.remove('hidden');
    } else {
      winRec.shellOpened = false;
      winRec.sftpLoaded = false;
      winRec.refs.termOverlay.classList.remove('hidden');
      winRec.refs.termOverlayMsg.textContent = 'Node disconnected';
      winRec.refs.termOverlayBtn.textContent = 'Connect Node';
      winRec.refs.termOverlayBtn.classList.remove('hidden');
    }
  }

  // SFTP Explorer
  async function loadSftpDir(winRec, targetPath) {
    if (getConn(winRec.hostId).status !== 'connected') {
      winRec.refs.sftpList.innerHTML = '<div style="padding:12px;" class="mono-dim">Node is not connected.</div>';
      return;
    }
    winRec.refs.sftpList.innerHTML = '<div style="padding:12px;" class="mono-dim">Loading directory...</div>';
    try {
      const res = await api.sftp.list(winRec.hostId, targetPath);
      winRec.sftpPath = res.path;
      winRec.sftpLoaded = true;
      winRec.refs.sftpPath.value = res.path;

      const frag = document.createDocumentFragment();
      if (!res.items.length) {
        const empty = document.createElement('div');
        empty.style.padding = '12px';
        empty.className = 'mono-dim';
        empty.textContent = '(Empty directory)';
        frag.appendChild(empty);
      } else {
        for (const item of res.items) {
          const row = document.createElement('div');
          row.className = `file-row${item.isDir ? ' is-dir' : ''}`;
          row.innerHTML = `
            <span class="file-icon">${item.isDir ? 'D' : item.isSymlink ? 'L' : 'F'}</span>
            <span class="file-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}${item.isDir ? '/' : ''}</span>
            <span class="file-size">${item.isDir ? '' : escapeHtml(formatBytes(item.size))}</span>
          `;
          row.addEventListener('click', () => {
            if (item.isDir) {
              loadSftpDir(winRec, item.path);
            } else {
              winRec.refs.sftpList.querySelectorAll('.file-row.selected').forEach((r) => r.classList.remove('selected'));
              row.classList.add('selected');
              previewSftpFile(winRec, item);
            }
          });
          frag.appendChild(row);
        }
      }
      winRec.refs.sftpList.innerHTML = '';
      winRec.refs.sftpList.appendChild(frag);
    } catch (err) {
      winRec.refs.sftpList.innerHTML = `<div style="padding:12px;color:var(--status-err);" class="mono-dim">SFTP Error: ${escapeHtml(err.message)}</div>`;
    }
  }

  async function previewSftpFile(winRec, item) {
    winRec.selectedFile = item;
    winRec.refs.sftpPreviewPath.textContent = `${item.path} (${formatBytes(item.size)} · ${item.permissions})`;
    winRec.refs.sftpDownload.classList.remove('hidden');
    winRec.refs.sftpPreviewBody.textContent = 'Reading file...';
    try {
      const res = await api.sftp.read(winRec.hostId, item.path);
      if (res.isBinary) {
        winRec.refs.sftpPreviewBody.textContent = `[Binary file · ${formatBytes(res.size)}]\nUse the Download button to save this file locally.`;
      } else {
        const suffix = res.truncated ? '\n\n--- [Preview truncated at 256 KB — click Download for full file] ---' : '';
        winRec.refs.sftpPreviewBody.textContent = res.content + suffix;
      }
    } catch (err) {
      winRec.refs.sftpPreviewBody.textContent = `Cannot read file: ${err.message}`;
    }
  }

  // Telemetry Sparkline & Device Inspector
  function buildSparklineSvg(values, colorVar) {
    const w = 220;
    const h = 44;
    if (!values || values.length < 2) {
      return `<svg class="spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><line x1="0" y1="${h - 2}" x2="${w}" y2="${h - 2}" stroke="var(--border)" stroke-width="1"/></svg>`;
    }
    const maxPts = 32;
    const step = w / (maxPts - 1);
    const offset = maxPts - values.length;
    const pts = values.map((v, idx) => {
      const x = (offset + idx) * step;
      const y = h - 3 - (Math.max(0, Math.min(100, v)) / 100) * (h - 6);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const firstX = (offset * step).toFixed(1);
    const lastX = ((offset + values.length - 1) * step).toFixed(1);
    const areaPts = `${firstX},${h} ${pts.join(' ')} ${lastX},${h}`;
    return `
      <svg class="spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        <line x1="0" y1="${(h / 2).toFixed(1)}" x2="${w}" y2="${(h / 2).toFixed(1)}" stroke="var(--border)" stroke-dasharray="2 3" stroke-width="1"/>
        <polygon points="${areaPts}" fill="${colorVar}" opacity="0.14"/>
        <polyline points="${pts.join(' ')}" fill="none" stroke="${colorVar}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
      </svg>
    `;
  }

  function renderTelemetryForWindow(winRec) {
    const conn = getConn(winRec.hostId);
    const t = conn.telemetry;
    const container = winRec.refs.teleBody;
    if (!t) {
      container.innerHTML = `<div class="mono-dim">${conn.status === 'connected' ? 'Collecting live telemetry from node...' : 'Connect this node to inspect live CPU, RAM, storage, and processes.'}</div>`;
      return;
    }

    const prevScroll = container.scrollTop;
    const loadStr = (t.loadAvg && t.loadAvg.length) ? t.loadAvg.join(' / ') : '—';
    const ipStr = (t.internalIps && t.internalIps.length) ? t.internalIps.join(', ') : '—';

    const blockRows = (t.blockDevices || []).map((d) => {
      const mediaTag = d.type === 'disk'
        ? (d.rotational ? '<span class="tag-hdd">HDD</span>' : '<span class="tag-ssd">SSD/NVMe</span>')
        : `<span class="tag-hdd">${escapeHtml(d.type)}</span>`;
      return `
        <tr>
          <td>${escapeHtml(d.name)}</td>
          <td>${mediaTag}</td>
          <td>${escapeHtml(formatBytes(d.size))}</td>
          <td>${escapeHtml(d.fstype || '—')}</td>
          <td>${escapeHtml(d.mountpoint || '—')}</td>
          <td>${escapeHtml(d.model || '—')}</td>
        </tr>
      `;
    }).join('');

    const mountItems = (t.mounts || []).map((m) => `
      <div class="mount-item">
        <div class="mount-top">
          <span><strong>${escapeHtml(m.mountpoint)}</strong> <span class="mono-dim">(${escapeHtml(m.filesystem)})</span></span>
          <span>${escapeHtml(formatBytes(m.used))} / ${escapeHtml(formatBytes(m.size))} (${m.usePct}%)</span>
        </div>
        <div class="mini-bar-track"><div class="mini-bar-fill" style="width:${Math.min(100, m.usePct)}%"></div></div>
      </div>
    `).join('');

    const procRows = (t.processes || []).map((p) => `
      <tr>
        <td>${escapeHtml(p.pid)}</td>
        <td>${escapeHtml(p.user)}</td>
        <td>${p.cpu.toFixed(1)}%</td>
        <td>${p.mem.toFixed(1)}%</td>
        <td>${escapeHtml(p.command)}</td>
      </tr>
    `).join('');

    container.innerHTML = `
      <div class="tele-meta-strip">
        <div class="kv-box"><div class="kv-label">Hostname</div><div class="kv-val" title="${escapeHtml(t.remoteHostname)}">${escapeHtml(t.remoteHostname || '—')}</div></div>
        <div class="kv-box"><div class="kv-label">Internal IP</div><div class="kv-val" title="${escapeHtml(ipStr)}">${escapeHtml(ipStr)}</div></div>
        <div class="kv-box"><div class="kv-label">Uptime</div><div class="kv-val">${escapeHtml(formatUptime(t.uptimeSec))}</div></div>
        <div class="kv-box"><div class="kv-label">Load (1/5/15m)</div><div class="kv-val">${escapeHtml(loadStr)}</div></div>
        <div class="kv-box"><div class="kv-label">Net RX / TX</div><div class="kv-val">${escapeHtml(formatBytes(t.rxBps))}/s · ${escapeHtml(formatBytes(t.txBps))}/s</div></div>
        <div class="kv-box"><div class="kv-label">Kernel</div><div class="kv-val" title="${escapeHtml(t.kernel)}">${escapeHtml(t.kernel || '—')}</div></div>
      </div>

      <div class="spark-grid">
        <div class="spark-card">
          <div class="spark-head">
            <div>
              <div class="kv-label">CPU Utilization</div>
              <div class="spark-big">${t.cpuPercent.toFixed(1)}%</div>
            </div>
            <div class="spark-sub">${t.cpuCores} vCPU · RTT ${t.rttMs}ms</div>
          </div>
          ${buildSparklineSvg(t.cpuHistory, 'var(--accent)')}
        </div>
        <div class="spark-card">
          <div class="spark-head">
            <div>
              <div class="kv-label">Memory Usage</div>
              <div class="spark-big">${t.memPercent.toFixed(1)}%</div>
            </div>
            <div class="spark-sub">${escapeHtml(formatBytes(t.memUsed))} / ${escapeHtml(formatBytes(t.memTotal))}</div>
          </div>
          ${buildSparklineSvg(t.memHistory, 'var(--status-ok)')}
        </div>
      </div>

      ${blockRows ? `
        <div>
          <h3 class="tele-section-title">Storage &amp; Block Devices (lsblk)</h3>
          <table class="data-table">
            <thead><tr><th>Device</th><th>Type</th><th>Size</th><th>FS</th><th>Mount</th><th>Model</th></tr></thead>
            <tbody>${blockRows}</tbody>
          </table>
        </div>
      ` : ''}

      ${mountItems ? `
        <div>
          <h3 class="tele-section-title">Mounted Filesystems (df)</h3>
          <div class="mount-list">${mountItems}</div>
        </div>
      ` : ''}

      ${procRows ? `
        <div>
          <h3 class="tele-section-title">Top Processes by CPU</h3>
          <table class="data-table">
            <thead><tr><th>PID</th><th>User</th><th>CPU</th><th>MEM</th><th>Command</th></tr></thead>
            <tbody>${procRows}</tbody>
          </table>
        </div>
      ` : ''}
    `;

    container.scrollTop = prevScroll;
  }

  // Floating Window Layout Actions
  function tileOpenWindows() {
    if (state.viewMode !== 'floating') applyViewMode('floating');
    const visible = Array.from(state.windows.values()).filter((w) => !w.minimized);
    if (!visible.length) return;
    const ws = el.workspace.getBoundingClientRect();
    const pad = 8;
    const n = visible.length;
    const maxCols = Math.max(1, Math.floor((ws.width - pad) / (340 + pad)));
    const desiredCols = n === 1 ? 1 : n <= 4 ? 2 : 3;
    const cols = Math.min(desiredCols, maxCols);
    const rows = Math.ceil(n / cols);
    const cellH = Math.max(240, Math.floor((ws.height - pad * (rows + 1)) / rows));

    visible.forEach((winRec, idx) => {
      winRec.maximized = false;
      winRec.el.classList.remove('maximized');
      const r = Math.floor(idx / cols);
      const isLastRow = r === rows - 1;
      const itemsInRow = isLastRow ? (n - r * cols) : cols;
      const c = idx % cols;
      const cellW = Math.max(340, Math.floor((ws.width - pad * (itemsInRow + 1)) / itemsInRow));
      applyWindowRect(winRec, {
        x: pad + c * (cellW + pad),
        y: pad + r * (cellH + pad),
        w: cellW,
        h: cellH
      });
      scheduleFit(winRec);
    });
  }

  function cascadeOpenWindows() {
    if (state.viewMode !== 'floating') applyViewMode('floating');
    const visible = Array.from(state.windows.values()).filter((w) => !w.minimized);
    if (!visible.length) return;
    const ws = el.workspace.getBoundingClientRect();
    const w = Math.min(760, Math.max(460, Math.floor(ws.width * 0.62)));
    const h = Math.min(520, Math.max(320, Math.floor(ws.height * 0.68)));
    visible.forEach((winRec, i) => {
      winRec.maximized = false;
      winRec.el.classList.remove('maximized');
      const offset = 16 + i * 32;
      applyWindowRect(winRec, {
        x: Math.max(8, Math.min(ws.width - w - 12, offset)),
        y: Math.max(8, Math.min(ws.height - h - 12, offset)),
        w,
        h
      });
      focusWindow(winRec.hostId, false);
      scheduleFit(winRec);
    });
  }

  // Broadcast Command
  async function sendBroadcast(payload) {
    const onlineHosts = state.hosts.filter((h) => getConn(h.id).status === 'connected');
    for (const h of onlineHosts) {
      let winRec = state.windows.get(h.id);
      if (!winRec) {
        winRec = openNodeWindow(h.id, { autoConnect: false, tab: 'terminal' });
      }
      if (winRec && !winRec.shellOpened) {
        await ensureShell(winRec);
      }
      api.ssh.writeShell(h.id, payload);
    }
  }

  // Logs Drawer
  function renderLogs() {
    el.logCountBadge.textContent = String(state.logs.length);
    const frag = document.createDocumentFragment();
    for (const entry of state.logs) {
      const div = document.createElement('div');
      div.className = 'log-line';
      const timeOnly = (entry.ts || '').slice(11, 19);
      div.innerHTML = `
        <span class="log-ts">${escapeHtml(timeOnly)}</span>
        <span class="log-lvl-${escapeHtml(entry.level)}">${escapeHtml((entry.level || 'info').toUpperCase())}</span>
        <span class="log-host" title="${escapeHtml(entry.hostLabel)}">${escapeHtml(entry.hostLabel)}</span>
        <span>${escapeHtml(entry.message)}</span>
      `;
      frag.appendChild(div);
    }
    el.logEntries.innerHTML = '';
    el.logEntries.appendChild(frag);
    el.logEntries.scrollTop = el.logEntries.scrollHeight;
  }

  // Host Add/Edit Modal
  function openHostModal(existingHost = null) {
    el.hostModalBackdrop.classList.remove('hidden');
    if (existingHost) {
      el.hostModalTitle.textContent = `Edit Node — ${existingHost.name}`;
      el.fieldId.value = existingHost.id;
      el.fieldName.value = existingHost.name;
      el.fieldHost.value = existingHost.host;
      el.fieldPort.value = existingHost.port || 22;
      el.fieldUser.value = existingHost.username || 'cc';
      el.fieldGroup.value = existingHost.group || 'chameleon-ssd';
      el.fieldKey.value = existingHost.privateKeyPath || 'C:\\key\\yizzz-mj-trace.pem';
      el.btnDeleteHost.classList.remove('hidden');
    } else {
      el.hostModalTitle.textContent = 'Add SSH Node';
      el.fieldId.value = '';
      el.fieldName.value = '';
      el.fieldHost.value = '';
      el.fieldPort.value = 22;
      el.fieldUser.value = 'cc';
      el.fieldGroup.value = 'chameleon-ssd';
      el.fieldKey.value = 'C:\\key\\yizzz-mj-trace.pem';
      el.btnDeleteHost.classList.add('hidden');
    }
    el.fieldName.focus();
  }

  function closeHostModal() {
    el.hostModalBackdrop.classList.add('hidden');
  }

  // Global Toolbar Wiring
  function bindGlobalEvents() {
    document.getElementById('btnToggleRail').addEventListener('click', () => {
      el.nodeRail.classList.toggle('collapsed');
      updateGridMetrics();
      fitAllTerminals();
    });

    document.getElementById('btnTheme').addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    el.btnModeGrid.addEventListener('click', () => applyViewMode('grid'));
    el.btnModeFloat.addEventListener('click', () => applyViewMode('floating'));

    el.gridColsGroup.querySelectorAll('[data-grid-cols]').forEach((btn) => {
      btn.addEventListener('click', () => applyGridCols(btn.dataset.gridCols));
    });

    document.getElementById('btnConnectAll').addEventListener('click', () => {
      api.ssh.connectAll();
    });

    document.getElementById('btnDisconnectAll').addEventListener('click', () => {
      api.ssh.disconnectAll();
    });

    document.getElementById('btnOpenAll').addEventListener('click', () => {
      const targets = state.hosts.filter((h) => getConn(h.id).status === 'connected');
      const list = targets.length ? targets : state.hosts;
      for (const h of list) openNodeWindow(h.id, { autoConnect: true });
      if (state.viewMode === 'floating') tileOpenWindows();
      else {
        updateGridMetrics();
        fitAllTerminals();
      }
    });

    document.getElementById('btnTile').addEventListener('click', tileOpenWindows);
    document.getElementById('btnCascade').addEventListener('click', cascadeOpenWindows);

    document.getElementById('btnMinimizeAll').addEventListener('click', () => {
      for (const winRec of state.windows.values()) {
        winRec.minimized = true;
        winRec.maximized = false;
        winRec.el.classList.add('minimized');
        winRec.el.classList.remove('maximized');
      }
      updateWorkspaceChrome();
    });

    document.getElementById('btnEmptyConnectGrid').addEventListener('click', () => {
      applyViewMode('grid');
      for (const h of state.hosts) {
        openNodeWindow(h.id, { autoConnect: true });
      }
      updateGridMetrics();
      fitAllTerminals();
    });

    document.getElementById('btnEmptyConnectTile').addEventListener('click', () => {
      applyViewMode('floating');
      for (const h of state.hosts) {
        openNodeWindow(h.id, { autoConnect: true });
      }
      tileOpenWindows();
    });

    document.getElementById('btnEmptyAddNode').addEventListener('click', () => openHostModal(null));
    document.getElementById('btnAddNode').addEventListener('click', () => openHostModal(null));

    // Broadcast bar
    document.getElementById('btnToggleBroadcast').addEventListener('click', () => {
      el.broadcastBar.classList.toggle('hidden');
      if (!el.broadcastBar.classList.contains('hidden')) {
        el.broadcastInput.focus();
      }
      fitAllTerminals();
    });

    document.getElementById('btnCloseBroadcast').addEventListener('click', () => {
      el.broadcastBar.classList.add('hidden');
      fitAllTerminals();
    });

    document.getElementById('btnBroadcastSend').addEventListener('click', () => {
      const cmd = el.broadcastInput.value.trim();
      if (!cmd) return;
      sendBroadcast(`${cmd}\n`);
      el.broadcastInput.select();
    });

    el.broadcastInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        const cmd = el.broadcastInput.value.trim();
        if (!cmd) return;
        sendBroadcast(`${cmd}\n`);
        el.broadcastInput.select();
      } else if (ev.key === 'Escape') {
        el.broadcastBar.classList.add('hidden');
        fitAllTerminals();
      }
    });

    document.getElementById('btnBroadcastCtrlC').addEventListener('click', () => {
      sendBroadcast('\x03');
    });

    el.nodeSearch.addEventListener('input', () => {
      state.searchQuery = el.nodeSearch.value;
      renderNodeList();
    });

    // Chameleon Lease Guard modal & controls
    document.getElementById('btnChameleon').addEventListener('click', () => {
      openChameleonPanel();
    });
    document.getElementById('btnCloseChameleon').addEventListener('click', closeChameleonPanel);
    el.chameleonBackdrop.addEventListener('click', (ev) => {
      if (ev.target === el.chameleonBackdrop) closeChameleonPanel();
    });
    document.getElementById('btnChameleonRefresh').addEventListener('click', async () => {
      const btn = document.getElementById('btnChameleonRefresh');
      btn.textContent = 'Refreshing...';
      btn.disabled = true;
      try {
        const res = await api.chameleon.refresh();
        applyChameleonPayload(res);
      } finally {
        btn.textContent = 'Refresh';
        btn.disabled = false;
      }
    });

    document.querySelectorAll('[data-ctab]').forEach((btn) => {
      btn.addEventListener('click', () => switchChameleonTab(btn.dataset.ctab));
    });

    el.calNodeType.addEventListener('change', () => {
      state.chameleon.calNodeType = el.calNodeType.value;
      renderHostCalendar();
    });

    el.calDays.addEventListener('change', () => {
      state.chameleon.calDays = Number(el.calDays.value) || 7;
      renderHostCalendar();
    });

    document.getElementById('btnSyncInstances').addEventListener('click', async () => {
      const btn = document.getElementById('btnSyncInstances');
      btn.textContent = 'Syncing...';
      btn.disabled = true;
      try {
        const res = await api.chameleon.syncInstances();
        if (res && res.hosts) {
          state.hosts = res.hosts;
          renderNodeList();
          renderChameleonInstances();
        }
      } catch (err) {
        showChameleonError(`Sync failed: ${err.message}`);
      } finally {
        btn.textContent = 'Sync All to SSH Deck';
        btn.disabled = false;
      }
    });

    document.getElementById('btnCfgPickKey').addEventListener('click', async () => {
      const picked = await api.hosts.pickKey();
      if (picked) el.cfgDefaultKey.value = picked;
    });

    document.getElementById('btnPickBackupDir').addEventListener('click', async () => {
      const picked = await api.backup.pickDir();
      if (picked) el.cfgBackupDir.value = picked;
    });

    document.getElementById('btnOpenBackupDir').addEventListener('click', () => {
      api.backup.openDir();
    });

    document.getElementById('btnTestNotify').addEventListener('click', () => {
      api.ui.testNotification();
      el.cfgTestResult.textContent = 'Sent test Windows desktop notification.';
    });

    document.getElementById('btnTestChameleon').addEventListener('click', async () => {
      el.cfgTestResult.textContent = 'Testing Keystone & Blazar API connection...';
      try {
        const res = await api.chameleon.test(readChameleonSettingsForm());
        el.cfgTestResult.textContent = `Connected to project ${res.projectName || res.projectId} (${res.leaseCount} lease(s) found).`;
      } catch (err) {
        el.cfgTestResult.textContent = `Test failed: ${err.message}`;
      }
    });

    el.chameleonSettingsForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      el.cfgTestResult.textContent = 'Saving settings...';
      try {
        state.chameleon.config = await api.chameleon.saveConfig(readChameleonSettingsForm());
        el.cfgTestResult.textContent = 'Settings saved locally. Polling Chameleon API...';
        state.backups = await api.backup.list();
        renderBackupArchives();
      } catch (err) {
        el.cfgTestResult.textContent = `Save error: ${err.message}`;
      }
    });

    document.getElementById('btnBackupAllNow').addEventListener('click', async () => {
      const btn = document.getElementById('btnBackupAllNow');
      btn.textContent = 'Backing up...';
      btn.disabled = true;
      el.backupStatusLine.textContent = 'Running tar/SSH backup across all configured nodes...';
      try {
        const res = await api.backup.runAll();
        if (res && res.archives) {
          state.backups = res.archives;
          renderBackupArchives();
        }
        const okCount = (res.results || []).filter((r) => r.ok).length;
        const total = (res.results || []).length;
        el.backupStatusLine.textContent = `Batch backup completed: ${okCount} / ${total} node(s) archived.`;
      } catch (err) {
        el.backupStatusLine.textContent = `Batch backup error: ${err.message}`;
      } finally {
        btn.textContent = 'Backup All Now';
        btn.disabled = false;
      }
    });

    document.getElementById('btnToggleLogs').addEventListener('click', () => {
      el.logDrawer.classList.toggle('hidden');
      fitAllTerminals();
    });

    document.getElementById('btnCloseLogs').addEventListener('click', () => {
      el.logDrawer.classList.add('hidden');
      fitAllTerminals();
    });

    // Modal handlers
    document.getElementById('btnCloseModal').addEventListener('click', closeHostModal);
    document.getElementById('btnCancelModal').addEventListener('click', closeHostModal);
    el.hostModalBackdrop.addEventListener('click', (ev) => {
      if (ev.target === el.hostModalBackdrop) closeHostModal();
    });

    document.getElementById('btnPickKey').addEventListener('click', async () => {
      const picked = await api.hosts.pickKey();
      if (picked) el.fieldKey.value = picked;
    });

    el.hostForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const payload = {
        id: el.fieldId.value || `node-${Date.now()}`,
        name: el.fieldName.value.trim(),
        host: el.fieldHost.value.trim(),
        port: Number(el.fieldPort.value) || 22,
        username: el.fieldUser.value.trim(),
        group: el.fieldGroup.value.trim(),
        privateKeyPath: el.fieldKey.value.trim()
      };
      state.hosts = await api.hosts.save(payload);
      closeHostModal();
      renderNodeList();
    });

    el.btnDeleteHost.addEventListener('click', async () => {
      const id = el.fieldId.value;
      if (!id) return;
      closeNodeWindow(id);
      state.hosts = await api.hosts.remove(id);
      closeHostModal();
      renderNodeList();
    });

    window.addEventListener('resize', () => {
      if (state.viewMode === 'grid') updateGridMetrics();
      else clampAllFloatingWindows();
      fitAllTerminals();
    });
  }

  // Chameleon Lease Guard & Backup Helpers
  function showChameleonError(msg) {
    if (!msg) {
      el.chameleonErrorBanner.classList.add('hidden');
      el.chameleonErrorBanner.textContent = '';
    } else {
      el.chameleonErrorBanner.classList.remove('hidden');
      el.chameleonErrorBanner.textContent = msg;
    }
  }

  function populateChameleonSettingsForm(cfg) {
    if (!cfg) return;
    el.cfgAuthUrl.value = cfg.authUrl || 'https://chi.uc.chameleoncloud.org:5000/v3';
    el.cfgCredId.value = cfg.appCredId || '';
    el.cfgCredSecret.value = cfg.appCredSecret || '';
    el.cfgDefaultUser.value = cfg.defaultUsername || 'cc';
    el.cfgPollSec.value = cfg.pollIntervalSec || 120;
    el.cfgDefaultKey.value = cfg.defaultPrivateKeyPath || 'C:\\key\\yizzz-mj-trace.pem';
    el.cfgNotifyEnabled.checked = cfg.notificationsEnabled !== false;
    el.cfgAutoExtend.checked = Boolean(cfg.autoExtendEnabled);
    el.cfgAutoBackup.checked = cfg.autoBackupEnabled !== false;
    el.cfgRemotePaths.value = cfg.backupRemotePaths || '/home/cc';
    el.cfgBackupDir.value = cfg.backupLocalDir || '';
  }

  function readChameleonSettingsForm() {
    return {
      authUrl: el.cfgAuthUrl.value.trim() || 'https://chi.uc.chameleoncloud.org:5000/v3',
      appCredId: el.cfgCredId.value.trim(),
      appCredSecret: el.cfgCredSecret.value.trim(),
      defaultUsername: el.cfgDefaultUser.value.trim() || 'cc',
      pollIntervalSec: Math.max(30, Number(el.cfgPollSec.value) || 120),
      defaultPrivateKeyPath: el.cfgDefaultKey.value.trim(),
      notificationsEnabled: el.cfgNotifyEnabled.checked,
      autoExtendEnabled: el.cfgAutoExtend.checked,
      autoBackupEnabled: el.cfgAutoBackup.checked,
      backupRemotePaths: el.cfgRemotePaths.value.trim() || '/home/cc',
      backupLocalDir: el.cfgBackupDir.value.trim()
    };
  }

  function switchChameleonTab(tabName) {
    state.chameleon.activeTab = tabName;
    document.querySelectorAll('[data-ctab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.ctab === tabName);
    });
    document.querySelectorAll('[data-cpane]').forEach((p) => {
      p.classList.toggle('active', p.dataset.cpane === tabName);
    });
    if (tabName === 'leases') renderChameleonLeases();
    else if (tabName === 'calendar') renderHostCalendar();
    else if (tabName === 'instances') renderChameleonInstances();
    else if (tabName === 'settings') renderBackupArchives();
  }

  async function openChameleonPanel(preferredTab = null) {
    el.chameleonBackdrop.classList.remove('hidden');
    if (state.chameleon.config) populateChameleonSettingsForm(state.chameleon.config);
    state.backups = await api.backup.list();
    renderBackupArchives();
    const targetTab = preferredTab || (state.chameleon.configured ? state.chameleon.activeTab : 'settings');
    switchChameleonTab(targetTab);
  }

  function closeChameleonPanel() {
    el.chameleonBackdrop.classList.add('hidden');
  }

  function updateChameleonBadge() {
    const { configured, snapshot, error } = state.chameleon;
    const badge = el.chameleonBadge;
    badge.className = 'count-chip';

    if (!configured) {
      badge.textContent = 'Setup';
      el.chameleonProjectLabel.textContent = 'Not configured';
      el.chameleonProjectLabel.className = 'status-pill';
      return;
    }

    if (error && !snapshot) {
      badge.textContent = 'Err';
      badge.classList.add('err');
      el.chameleonProjectLabel.textContent = 'API Error';
      return;
    }

    if (!snapshot) {
      badge.textContent = '...';
      el.chameleonProjectLabel.textContent = 'Syncing...';
      return;
    }

    el.chameleonProjectLabel.textContent = `${snapshot.projectName || 'CHI@UC'} · ${snapshot.leases.length} lease(s)`;
    el.chameleonProjectLabel.className = 'status-pill has-online';

    const leases = snapshot.leases || [];
    const active = leases.filter((l) => l.status === 'ACTIVE');
    const errCount = leases.filter((l) => l.status === 'ERROR').length;
    const soonCount = active.filter((l) => (l.endMs - Date.now()) / 3600000 <= 48).length;
    const critCount = active.filter((l) => (l.endMs - Date.now()) / 3600000 <= 6).length;

    if (critCount > 0 || errCount > 0) {
      badge.classList.add('err');
      badge.textContent = critCount > 0 ? `${critCount} <6h` : `${errCount} ERR`;
    } else if (soonCount > 0) {
      badge.classList.add('warn');
      badge.textContent = `${soonCount} <48h`;
    } else {
      badge.classList.add('ok');
      badge.textContent = `${active.length} Active`;
    }
  }

  function applyChameleonPayload(payload) {
    state.chameleon.configured = Boolean(payload && payload.configured);
    state.chameleon.snapshot = (payload && payload.snapshot) || null;
    state.chameleon.error = (payload && payload.error) || null;

    showChameleonError(state.chameleon.error);
    updateChameleonBadge();

    // Refresh node cards with live lease countdowns
    for (const h of state.hosts) patchNodeCard(h.id);

    // Populate nodeType filter dropdown
    const snap = state.chameleon.snapshot;
    if (snap && Array.isArray(snap.nodeTypes) && snap.nodeTypes.length) {
      const types = ['ALL', ...snap.nodeTypes];
      if (!types.includes(state.chameleon.calNodeType)) {
        state.chameleon.calNodeType = types.includes('storage_nvme') ? 'storage_nvme' : types[0];
      }
      el.calNodeType.innerHTML = types
        .map((t) => `<option value="${escapeHtml(t)}"${t === state.chameleon.calNodeType ? ' selected' : ''}>${escapeHtml(t === 'ALL' ? 'All Node Types' : t)}</option>`)
        .join('');
    }

    if (!el.chameleonBackdrop.classList.contains('hidden')) {
      if (state.chameleon.activeTab === 'leases') renderChameleonLeases();
      else if (state.chameleon.activeTab === 'calendar') renderHostCalendar();
      else if (state.chameleon.activeTab === 'instances') renderChameleonInstances();
    }
  }

  function renderChameleonLeases() {
    const snap = state.chameleon.snapshot;
    if (!state.chameleon.configured) {
      el.leaseSummaryStrip.innerHTML = '';
      el.leasesTableWrap.innerHTML = '<div style="padding:16px;" class="mono-dim">Configure your CHI-231080 Application Credential in the <strong>Backup &amp; Settings</strong> tab to monitor live leases, countdowns, and auto-extend rules.</div>';
      return;
    }
    if (!snap) {
      el.leaseSummaryStrip.innerHTML = '';
      el.leasesTableWrap.innerHTML = '<div style="padding:16px;" class="mono-dim">Loading leases from Blazar API...</div>';
      return;
    }

    const leases = snap.leases || [];
    const active = leases.filter((l) => l.status === 'ACTIVE');
    const pending = leases.filter((l) => l.status === 'PENDING');
    const errors = leases.filter((l) => l.status === 'ERROR');
    const queued = active.filter((l) => l.blockedAfter);
    const inWindow = active.filter((l) => (l.endMs - Date.now()) / 3600000 <= 48);

    el.leaseSummaryStrip.innerHTML = `
      <div class="kv-box"><div class="kv-label">Active Leases</div><div class="kv-val">${active.length}</div></div>
      <div class="kv-box"><div class="kv-label">In 48h Extend Window</div><div class="kv-val">${inWindow.length}</div></div>
      <div class="kv-box"><div class="kv-label">Queued Behind</div><div class="kv-val">${queued.length}</div></div>
      <div class="kv-box"><div class="kv-label">Pending / Error</div><div class="kv-val">${pending.length} / ${errors.length}</div></div>
    `;

    if (!leases.length) {
      el.leasesTableWrap.innerHTML = '<div style="padding:16px;" class="mono-dim">No active or pending leases found in this project.</div>';
      return;
    }

    const rows = leases.map((l) => {
      const remMs = l.endMs - Date.now();
      const statusCls = l.status === 'ACTIVE' ? 'active' : l.status === 'PENDING' ? 'pending' : 'error';
      const hostsLabel = (l.nodeNames && l.nodeNames.length)
        ? l.nodeNames.join(', ')
        : (l.floatingIpCount ? `${l.floatingIpCount} FIP only` : '—');
      const queueCell = l.blockedAfter
        ? `<span class="queue-tag">Booked behind (${escapeHtml(formatLocalDateTime(l.nextBookingStartIso))})</span>`
        : l.nextBookingStartIso
          ? `<span class="queue-tag open">Open (+${escapeHtml(l.freeGapHours)}h gap)</span>`
          : '<span class="queue-tag open">Open after</span>';

      const matchedHost = state.hosts.find((h) => normalizeName(h.name) === normalizeName(l.name));
      const canExtend = l.status === 'ACTIVE' && !l.blockedAfter;

      return `
        <tr>
          <td><strong>${escapeHtml(l.name)}</strong></td>
          <td>${escapeHtml(hostsLabel)}</td>
          <td><span class="status-badge ${statusCls}">${escapeHtml(l.status)}</span></td>
          <td>${escapeHtml(formatLocalDateTime(l.endIso))}</td>
          <td>${escapeHtml(formatRemaining(remMs))}</td>
          <td>${queueCell}</td>
          <td>
            <div class="tool-group">
              ${canExtend ? `<button class="btn btn-sm" data-extend-lease="${escapeHtml(l.id)}" data-max-before="${l.nextBookingStartIso ? new Date(l.nextBookingStartIso).getTime() : ''}">Extend</button>` : ''}
              ${matchedHost ? `<button class="btn btn-sm" data-backup-host="${escapeHtml(matchedHost.id)}">Backup</button>` : ''}
            </div>
          </td>
        </tr>
      `;
    }).join('');

    el.leasesTableWrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr><th>Lease Name</th><th>Allocated Node</th><th>Status</th><th>Ends (Local)</th><th>Remaining</th><th>Calendar Queue</th><th>Actions</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;

    el.leasesTableWrap.querySelectorAll('[data-extend-lease]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const leaseId = btn.dataset.extendLease;
        const maxBeforeMs = btn.dataset.maxBefore ? Number(btn.dataset.maxBefore) : null;
        btn.textContent = 'Extending...';
        btn.disabled = true;
        try {
          await api.chameleon.extendLease(leaseId, { targetDaysFromNow: 6.9, maxBeforeMs });
          showChameleonError(null);
        } catch (err) {
          showChameleonError(`Extend lease failed: ${err.message}`);
        } finally {
          btn.textContent = 'Extend';
          btn.disabled = false;
        }
      });
    });

    el.leasesTableWrap.querySelectorAll('[data-backup-host]').forEach((btn) => {
      btn.addEventListener('click', () => triggerNodeBackup(btn.dataset.backupHost));
    });
  }

  function renderHostCalendar() {
    const snap = state.chameleon.snapshot;
    if (!snap || !Array.isArray(snap.calendarHosts) || !snap.calendarHosts.length) {
      el.calGridWrap.innerHTML = '<div style="padding:16px;" class="mono-dim">Configure Chameleon API credentials to load the live Blazar Host Calendar.</div>';
      return;
    }

    const days = state.chameleon.calDays || 7;
    const now = Date.now();
    const startMs = now - 6 * 3600 * 1000;
    const spanMs = days * 24 * 3600 * 1000;
    const endMs = startMs + spanMs;
    const nowPct = ((now - startMs) / spanMs) * 100;

    const filterType = state.chameleon.calNodeType;
    const hosts = snap.calendarHosts.filter((h) => filterType === 'ALL' || h.nodeType === filterType);

    // Day headers
    const dayTicks = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(startMs + i * 24 * 3600 * 1000);
      dayTicks.push(d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
    }

    const gridLines = [];
    for (let i = 1; i < days; i++) {
      gridLines.push(`<div class="cal-grid-line" style="left:${((i / days) * 100).toFixed(2)}%"></div>`);
    }
    const gridLinesHtml = gridLines.join('');

    const headerHtml = `
      <div class="cal-header-row">
        <div class="cal-host-label">Host (${hosts.length})</div>
        <div class="cal-days-header" style="grid-template-columns: repeat(${days}, 1fr);">
          ${dayTicks.map((lbl) => `<div class="cal-day-tick">${escapeHtml(lbl)}</div>`).join('')}
        </div>
      </div>
    `;

    const bodyRows = hosts.map((h) => {
      const bars = (h.reservations || [])
        .filter((r) => r.endMs > startMs && r.startMs < endMs)
        .map((r) => {
          const left = Math.max(0, ((r.startMs - startMs) / spanMs) * 100);
          const right = Math.min(100, ((r.endMs - startMs) / spanMs) * 100);
          const width = Math.max(0.8, right - left);
          const label = r.isOwn ? (r.leaseName || 'Your Lease') : 'Booked';
          const tip = `${label}\nStart: ${formatLocalDateTime(r.startIso)}\nEnd: ${formatLocalDateTime(r.endIso)}`;
          return `<div class="cal-bar ${r.isOwn ? 'own' : 'other'}" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%" title="${escapeHtml(tip)}">${escapeHtml(label)}</div>`;
        })
        .join('');

      return `
        <div class="cal-host-row">
          <div class="cal-host-label" title="${escapeHtml(h.nodeType)} · ${h.vcpus} vCPU">
            <span>${escapeHtml(h.nodeName)}</span>
          </div>
          <div class="cal-track">
            ${gridLinesHtml}
            <div class="cal-now-line" style="left:${nowPct.toFixed(2)}%"></div>
            ${bars}
          </div>
        </div>
      `;
    }).join('');

    el.calGridWrap.innerHTML = headerHtml + bodyRows;
  }

  function renderChameleonInstances() {
    const snap = state.chameleon.snapshot;
    if (!snap) {
      el.instancesTableWrap.innerHTML = '<div style="padding:16px;" class="mono-dim">Configure Chameleon API credentials to list and sync Nova instances.</div>';
      return;
    }
    const instances = snap.instances || [];
    if (!instances.length) {
      el.instancesTableWrap.innerHTML = '<div style="padding:16px;" class="mono-dim">No active baremetal instances found in this project.</div>';
      return;
    }

    const rows = instances.map((inst) => {
      const inDeck = state.hosts.some(
        (h) => normalizeName(h.name) === normalizeName(inst.name) || (inst.floatingIp && h.host === inst.floatingIp)
      );
      return `
        <tr>
          <td><strong>${escapeHtml(inst.name)}</strong></td>
          <td><span class="status-badge ${inst.status === 'ACTIVE' ? 'active' : 'warn'}">${escapeHtml(inst.status)}</span></td>
          <td>${escapeHtml(inst.privateIp || '—')}</td>
          <td>${escapeHtml(inst.floatingIp || '—')}</td>
          <td>${escapeHtml(inst.keyName || '—')}</td>
          <td>${inDeck ? '<span class="queue-tag open">In SSH Deck</span>' : '<span class="status-badge pending">New</span>'}</td>
        </tr>
      `;
    }).join('');

    el.instancesTableWrap.innerHTML = `
      <table class="data-table">
        <thead>
          <tr><th>Instance Name</th><th>Status</th><th>Private IP</th><th>Floating IP</th><th>Key Pair</th><th>Sync State</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  function renderBackupArchives() {
    const list = state.backups || [];
    if (!list.length) {
      el.backupListWrap.innerHTML = '<div style="padding:12px;" class="mono-dim">No backup archives created yet. Click "Backup All Now" or use the Backup button on any node card.</div>';
      return;
    }
    const rows = list.map((b) => `
      <tr>
        <td title="${escapeHtml(b.fullPath)}">${escapeHtml(b.fileName)}</td>
        <td>${escapeHtml(formatBytes(b.size))}</td>
        <td>${escapeHtml(b.reason)}</td>
        <td>${escapeHtml(formatLocalDateTime(b.mtime))}</td>
      </tr>
    `).join('');
    el.backupListWrap.innerHTML = `
      <table class="data-table">
        <thead><tr><th>Archive</th><th>Size</th><th>Trigger</th><th>Created</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  async function triggerNodeBackup(hostId) {
    if (state.backupBusy.has(hostId)) return;
    state.backupBusy.add(hostId);
    patchNodeCard(hostId);
    try {
      const res = await api.backup.runNode(hostId);
      if (res && res.archives) {
        state.backups = res.archives;
        renderBackupArchives();
      }
      if (res && res.meta) {
        el.backupStatusLine.textContent = `Saved ${res.meta.fileName} (${formatBytes(res.meta.bytes)})`;
      }
    } catch (err) {
      el.backupStatusLine.textContent = `Backup failed: ${err.message}`;
    } finally {
      state.backupBusy.delete(hostId);
      patchNodeCard(hostId);
    }
  }

  // IPC Subscriptions
  function bindIpcEvents() {
    api.events.onStatus((statusObj) => {
      state.connStates[statusObj.id] = statusObj;
      const winRec = state.windows.get(statusObj.id);
      if (winRec) {
        updateWindowStatus(winRec);
        if (winRec.activeTab === 'telemetry') renderTelemetryForWindow(winRec);
      }
      patchNodeCard(statusObj.id);
      updateClusterBadge();
      updateWorkspaceChrome();
    });

    api.events.onTelemetry(({ id, telemetry, latencyMs }) => {
      const prev = getConn(id);
      state.connStates[id] = { ...prev, telemetry, latencyMs };
      const winRec = state.windows.get(id);
      if (winRec) {
        winRec.refs.rtt.textContent = `${latencyMs} ms`;
        if (winRec.activeTab === 'telemetry') renderTelemetryForWindow(winRec);
      }
      patchNodeCard(id);
    });

    api.events.onPtyData(({ id, data }) => {
      const winRec = state.windows.get(id);
      if (winRec && winRec.term) {
        winRec.term.write(data);
      }
    });

    api.events.onPtyExit(({ id }) => {
      const winRec = state.windows.get(id);
      if (winRec && winRec.term) {
        winRec.shellOpened = false;
        winRec.term.write('\r\n\x1b[33m[Shell session exited — click "New Shell" to restart]\x1b[0m\r\n');
      }
    });

    api.events.onLog((entry) => {
      state.logs.push(entry);
      if (state.logs.length > 250) state.logs.shift();
      renderLogs();
    });

    api.events.onChameleonSnapshot((payload) => {
      applyChameleonPayload(payload);
    });

    api.events.onHostsUpdated((hosts) => {
      state.hosts = hosts;
      renderNodeList();
      renderChameleonInstances();
    });

    api.events.onBackupUpdated((archives) => {
      state.backups = archives || [];
      renderBackupArchives();
    });
  }

  async function init() {
    applyTheme(state.theme);
    applyGridCols(state.gridCols);
    applyViewMode(state.viewMode);
    bindGlobalEvents();
    bindIpcEvents();

    const [hosts, connStates, logs, paths, chamCfg, chamSnap, backups] = await Promise.all([
      api.hosts.list(),
      api.ssh.getStates(),
      api.ui.getLogs(),
      api.ui.getPaths(),
      api.chameleon.getConfig(),
      api.chameleon.getSnapshot(),
      api.backup.list()
    ]);

    state.hosts = hosts;
    state.connStates = connStates;
    state.logs = logs;
    state.chameleon.config = chamCfg;
    state.backups = backups || [];
    if (paths && paths.logFilePath) {
      el.logFilePathLabel.textContent = paths.logFilePath;
    }

    populateChameleonSettingsForm(chamCfg);
    applyChameleonPayload(chamSnap);
    renderNodeList();
    renderLogs();
    renderBackupArchives();
    updateWorkspaceChrome();

    // Tick lease countdown labels every 30s locally
    setInterval(() => {
      if (!state.chameleon.snapshot) return;
      updateChameleonBadge();
      for (const h of state.hosts) patchNodeCard(h.id);
      if (!el.chameleonBackdrop.classList.contains('hidden') && state.chameleon.activeTab === 'leases') {
        renderChameleonLeases();
      }
    }, 30000);
  }

  init();
})();
