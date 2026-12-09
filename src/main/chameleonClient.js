const DEFAULT_AUTH_URL = 'https://chi.uc.chameleoncloud.org:5000/v3';
const DEFAULT_BLAZAR_URL = 'https://chi.uc.chameleoncloud.org:1234/v1';
const DEFAULT_NOVA_URL = 'https://chi.uc.chameleoncloud.org:8774/v2.1';

function parseUtcDate(str) {
  if (!str) return null;
  const s = String(str).trim();
  if (!s) return null;
  if (s.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const iso = s.includes('T') ? `${s}Z` : `${s.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatBlazarUtc(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function extractNodeNameFromReservation(res) {
  if (!res) return null;
  const raw = res.resource_properties;
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const str = JSON.stringify(parsed);
    const m = str.match(/"\$node_name","([^"]+)"/);
    if (m) return m[1];
    const m2 = str.match(/"\$node_type","([^"]+)"/);
    if (m2) return m2[1];
  } catch {}
  return null;
}

function findEndpoint(catalog, types) {
  if (!Array.isArray(catalog)) return null;
  for (const svc of catalog) {
    if (!types.includes(svc.type)) continue;
    const pub = (svc.endpoints || []).find((e) => e.interface === 'public');
    if (pub && pub.url) return pub.url.replace(/\/+$/, '');
  }
  return null;
}

class ChameleonClient {
  constructor() {
    this.token = null;
    this.tokenExpiresAt = 0;
    this.projectId = null;
    this.projectName = null;
    this.blazarUrl = DEFAULT_BLAZAR_URL;
    this.novaUrl = DEFAULT_NOVA_URL;
    this.authSignature = null;
  }

  invalidateToken() {
    this.token = null;
    this.tokenExpiresAt = 0;
    this.authSignature = null;
  }

  async authenticate(config) {
    const authUrl = (config.authUrl || DEFAULT_AUTH_URL).replace(/\/+$/, '');
    const id = (config.appCredId || '').trim();
    const secret = (config.appCredSecret || '').trim();
    if (!id || !secret) {
      throw new Error('Chameleon Application Credential ID and Secret are required.');
    }

    const sig = `${authUrl}|${id}|${secret}`;
    if (this.token && this.authSignature === sig && Date.now() < this.tokenExpiresAt - 120000) {
      return this.token;
    }

    const tokenEndpoint = authUrl.endsWith('/v3') ? `${authUrl}/auth/tokens` : `${authUrl}/v3/auth/tokens`;
    const body = {
      auth: {
        identity: {
          methods: ['application_credential'],
          application_credential: { id, secret }
        }
      }
    };

    const res = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Keystone auth failed (HTTP ${res.status}): ${errText.slice(0, 220)}`);
    }

    const token = res.headers.get('x-subject-token');
    if (!token) throw new Error('Keystone did not return X-Subject-Token');

    const data = await res.json();
    const tokInfo = data.token || {};
    this.token = token;
    this.authSignature = sig;
    this.tokenExpiresAt = tokInfo.expires_at ? new Date(tokInfo.expires_at).getTime() : Date.now() + 3000000;
    this.projectId = tokInfo.project ? tokInfo.project.id : null;
    this.projectName = tokInfo.project ? tokInfo.project.name : null;

    const catalog = tokInfo.catalog || [];
    const blazar = findEndpoint(catalog, ['reservation']);
    const nova = findEndpoint(catalog, ['compute']);
    if (blazar) this.blazarUrl = blazar;
    if (nova) this.novaUrl = nova;

    return token;
  }

  async apiRequest(config, url, options = {}, retryAuth = true) {
    const token = await this.authenticate(config);
    const res = await fetch(url, {
      ...options,
      headers: {
        'X-Auth-Token': token,
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      },
      signal: AbortSignal.timeout(20000)
    });

    if (res.status === 401 && retryAuth) {
      this.invalidateToken();
      return this.apiRequest(config, url, options, false);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenStack API error (HTTP ${res.status}): ${errText.slice(0, 260)}`);
    }

    if (res.status === 204) return null;
    return res.json();
  }

  async testConnection(config) {
    this.invalidateToken();
    await this.authenticate(config);
    const leasesData = await this.apiRequest(config, `${this.blazarUrl}/leases`);
    const count = Array.isArray(leasesData && leasesData.leases) ? leasesData.leases.length : 0;
    return {
      ok: true,
      projectId: this.projectId,
      projectName: this.projectName,
      blazarUrl: this.blazarUrl,
      novaUrl: this.novaUrl,
      leaseCount: count
    };
  }

  async getSnapshot(config) {
    await this.authenticate(config);

    const [leasesRes, hostsRes, allocsRes, serversRes] = await Promise.all([
      this.apiRequest(config, `${this.blazarUrl}/leases`),
      this.apiRequest(config, `${this.blazarUrl}/os-hosts`).catch(() => ({ hosts: [] })),
      this.apiRequest(config, `${this.blazarUrl}/os-hosts/allocations`).catch(() => ({ allocations: [] })),
      this.apiRequest(config, `${this.novaUrl}/servers/detail`).catch(() => ({ servers: [] }))
    ]);

    const nowMs = Date.now();
    const rawLeases = (leasesRes && leasesRes.leases) || [];
    const rawHosts = (hostsRes && hostsRes.hosts) || [];
    const rawAllocs = (allocsRes && allocsRes.allocations) || [];
    const rawServers = (serversRes && serversRes.servers) || [];

    // Build host lookup by id
    const hostById = new Map();
    for (const h of rawHosts) {
      const nodeName = h.node_name || h.hypervisor_hostname || h.service_name || h.id;
      const nodeType = h.node_type || 'other';
      hostById.set(String(h.id), {
        id: String(h.id),
        nodeName,
        nodeType,
        vcpus: h.vcpus || 0,
        memoryMb: h.memory_mb || 0,
        diskGb: h.local_gb || 0,
        reservable: h.reservable !== false
      });
    }

    // Build lease ID set belonging to current project
    const ownLeaseIds = new Set(rawLeases.map((l) => l.id));
    const leaseById = new Map(rawLeases.map((l) => [l.id, l]));

    // Map allocations per physical host & per lease
    const allocsByHostId = new Map();
    const hostIdsByLeaseId = new Map();

    for (const entry of rawAllocs) {
      const hId = String(entry.resource_id);
      const list = (entry.reservations || []).map((r) => {
        const start = parseUtcDate(r.start_date);
        const end = parseUtcDate(r.end_date);
        const isOwn = ownLeaseIds.has(r.lease_id);
        const ownLease = leaseById.get(r.lease_id);
        if (isOwn) {
          if (!hostIdsByLeaseId.has(r.lease_id)) hostIdsByLeaseId.set(r.lease_id, new Set());
          hostIdsByLeaseId.get(r.lease_id).add(hId);
        }
        return {
          reservationId: r.id,
          leaseId: r.lease_id,
          leaseName: ownLease ? ownLease.name : null,
          isOwn,
          startIso: start ? start.toISOString() : null,
          endIso: end ? end.toISOString() : null,
          startMs: start ? start.getTime() : 0,
          endMs: end ? end.getTime() : 0
        };
      }).filter((r) => r.endMs > nowMs - 24 * 3600 * 1000);

      list.sort((a, b) => a.startMs - b.startMs);
      allocsByHostId.set(hId, list);
    }

    // Build structured leases
    const leases = rawLeases
      .filter((l) => l.status !== 'TERMINATED')
      .map((l) => {
        const start = parseUtcDate(l.start_date);
        const end = parseUtcDate(l.end_date);
        const startMs = start ? start.getTime() : 0;
        const endMs = end ? end.getTime() : 0;
        const remainingMs = endMs - nowMs;
        const remainingHours = remainingMs / 3600000;

        const hostReservations = (l.reservations || []).filter((r) => r.resource_type === 'physical:host');
        const fipReservations = (l.reservations || []).filter((r) => r.resource_type === 'virtual:floatingip');

        // Allocated physical host IDs and node names
        const allocatedHostIds = Array.from(hostIdsByLeaseId.get(l.id) || []);
        const nodeNames = allocatedHostIds
          .map((hid) => (hostById.get(hid) ? hostById.get(hid).nodeName : hid));
        if (!nodeNames.length) {
          for (const hr of hostReservations) {
            const extracted = extractNodeNameFromReservation(hr);
            if (extracted) nodeNames.push(extracted);
          }
        }

        // Check if another booking sits behind this lease on any allocated host
        let blockedAfter = false;
        let nextBookingStartIso = null;
        let freeGapHours = null;

        for (const hid of allocatedHostIds) {
          const hostAllocs = allocsByHostId.get(hid) || [];
          const nextAlloc = hostAllocs.find((a) => a.leaseId !== l.id && a.startMs >= endMs - 60000);
          if (nextAlloc) {
            const gapHrs = Math.max(0, (nextAlloc.startMs - endMs) / 3600000);
            if (freeGapHours === null || gapHrs < freeGapHours) {
              freeGapHours = Number(gapHrs.toFixed(1));
              nextBookingStartIso = nextAlloc.startIso;
            }
            // Consider blocked for meaningful extension if next booking starts within 24 hours
            if (gapHrs < 24) {
              blockedAfter = true;
            }
          }
        }

        const beforeEndEvent = (l.events || []).find((e) => e.event_type === 'before_end_lease');
        const beforeEndDate = beforeEndEvent ? parseUtcDate(beforeEndEvent.time) : null;

        const inExtendWindow = l.status === 'ACTIVE' && remainingHours > 0 && remainingHours <= 48;

        return {
          id: l.id,
          name: l.name,
          status: l.status,
          degraded: Boolean(l.degraded),
          startIso: start ? start.toISOString() : null,
          endIso: end ? end.toISOString() : null,
          startMs,
          endMs,
          remainingMs,
          remainingHours: Number(remainingHours.toFixed(2)),
          beforeEndIso: beforeEndDate ? beforeEndDate.toISOString() : null,
          hostCount: hostReservations.reduce((sum, r) => sum + (Number(r.min) || 0), 0),
          floatingIpCount: fipReservations.reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
          nodeNames,
          allocatedHostIds,
          inExtendWindow,
          blockedAfter,
          nextBookingStartIso,
          freeGapHours
        };
      });

    leases.sort((a, b) => {
      const order = { ACTIVE: 0, PENDING: 1, ERROR: 2 };
      const oa = order[a.status] ?? 9;
      const ob = order[b.status] ?? 9;
      if (oa !== ob) return oa - ob;
      return a.endMs - b.endMs;
    });

    // Build Host Calendar rows
    const nodeTypesSet = new Set();
    const calendarHosts = Array.from(hostById.values()).map((h) => {
      nodeTypesSet.add(h.nodeType);
      return {
        ...h,
        reservations: allocsByHostId.get(h.id) || []
      };
    });
    calendarHosts.sort((a, b) => a.nodeName.localeCompare(b.nodeName, undefined, { numeric: true }));

    // Build Nova Instances
    const instances = rawServers.map((s) => {
      let privateIp = '';
      let floatingIp = '';
      const addrs = s.addresses || {};
      for (const netList of Object.values(addrs)) {
        if (!Array.isArray(netList)) continue;
        for (const a of netList) {
          const type = a['OS-EXT-IPS:type'];
          if (type === 'floating' && !floatingIp) floatingIp = a.addr;
          else if (type === 'fixed' && !privateIp) privateIp = a.addr;
          else if (!privateIp) privateIp = a.addr;
        }
      }
      return {
        id: s.id,
        name: s.name,
        status: s.status,
        keyName: s.key_name || '',
        privateIp,
        floatingIp,
        created: s.created || ''
      };
    });

    return {
      fetchedAt: new Date().toISOString(),
      projectId: this.projectId,
      projectName: this.projectName,
      leases,
      instances,
      calendarHosts,
      nodeTypes: Array.from(nodeTypesSet).sort()
    };
  }

  async extendLease(config, leaseId, options = {}) {
    await this.authenticate(config);
    const currentRes = await this.apiRequest(config, `${this.blazarUrl}/leases/${leaseId}`);
    const lease = (currentRes && currentRes.lease) || currentRes;
    if (!lease || !lease.end_date) {
      throw new Error('Could not read current lease details');
    }

    const currentEnd = parseUtcDate(lease.end_date);
    if (!currentEnd) throw new Error('Invalid lease end_date');

    // Chameleon max lease duration from now is 7 days; default target is 6 days 23 hours from now
    const maxAllowedMs = Date.now() + (6.95 * 24 * 3600 * 1000);
    let desiredEndMs;
    if (options.targetDaysFromNow) {
      desiredEndMs = Date.now() + Math.min(6.95, Number(options.targetDaysFromNow)) * 24 * 3600 * 1000;
    } else if (options.addHours) {
      desiredEndMs = Math.min(maxAllowedMs, currentEnd.getTime() + Number(options.addHours) * 3600 * 1000);
    } else {
      desiredEndMs = maxAllowedMs;
    }

    // If next booking is known, cap cleanly 15 minutes before it
    if (options.maxBeforeMs && desiredEndMs > options.maxBeforeMs - 15 * 60 * 1000) {
      desiredEndMs = options.maxBeforeMs - 15 * 60 * 1000;
    }

    if (desiredEndMs <= currentEnd.getTime() + 10 * 60 * 1000) {
      throw new Error('No additional extension time available before the 7-day cap or next booking.');
    }

    const newEndUtc = formatBlazarUtc(new Date(desiredEndMs));
    const updated = await this.apiRequest(config, `${this.blazarUrl}/leases/${leaseId}`, {
      method: 'PUT',
      body: JSON.stringify({ end_date: newEndUtc })
    });

    return {
      ok: true,
      leaseId,
      previousEndIso: currentEnd.toISOString(),
      newEndUtc,
      lease: (updated && updated.lease) || updated
    };
  }
}

module.exports = { ChameleonClient, DEFAULT_AUTH_URL };
