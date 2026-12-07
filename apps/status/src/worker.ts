interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

interface Env {
  STATUS_KV: KVNamespace;
  DD_API_KEY?: string;
  DD_SITE?: string;
}

type ServiceStatus = 'operational' | 'degraded' | 'outage';

interface ServiceDefinition {
  id: string;
  product: string;
  name: string;
  description: string;
  url: string;
  validate: (res: Response, bodyText: string) => boolean;
}

interface DailyBucket {
  checks: number;
  ok: number;
  degraded: number;
  failed: number;
  sumLatencyMs: number;
}

interface ServiceState {
  status: ServiceStatus;
  latencyMs: number;
  checkedAt: number;
  error?: string;
  days: Record<string, DailyBucket>;
}

interface StoredState {
  updatedAt: number;
  services: Record<string, ServiceState>;
}

interface IncidentEntry {
  id: string;
  title: string;
  status: 'investigating' | 'identified' | 'monitoring' | 'resolved';
  impact: 'minor' | 'major' | 'critical';
  createdAt: string;
  updatedAt?: string;
  summary: string;
}

const STATE_KEY = 'state:v1';
const INCIDENTS_KEY = 'incidents:v1';
const STALE_MS = 4 * 60 * 1000;
const DEGRADED_LATENCY_MS = 2500;
const DAYS_TO_KEEP = 90;

const SERVICES: ServiceDefinition[] = [
  {
    id: 'toggle-web',
    product: 'Toggle',
    name: 'Web & Dashboard',
    description: 'Marketing site, docs, and dashboard shell at toggle.x1991labs.com',
    url: 'https://toggle.x1991labs.com/',
    validate: (res) => res.status === 200,
  },
  {
    id: 'toggle-api',
    product: 'Toggle',
    name: 'Control Plane & Database',
    description: 'Authenticated API, PostgreSQL schema, and readiness probe',
    url: 'https://toggle.x1991labs.com/api/health/ready',
    validate: (res, text) => {
      if (res.status !== 200) return false;
      try {
        const j = JSON.parse(text) as { ok?: boolean; schemaReady?: boolean; authConfigured?: boolean };
        return j.ok === true && j.schemaReady === true && j.authConfigured === true;
      } catch {
        return false;
      }
    },
  },
  {
    id: 'toggle-edge',
    product: 'Toggle',
    name: 'Edge SDK Delivery',
    description: 'Global ruleset evaluation and SDK metadata endpoints',
    url: 'https://toggle.x1991labs.com/api/v1/openapi.json',
    validate: (res, text) => {
      if (res.status !== 200) return false;
      try {
        const j = JSON.parse(text) as { openapi?: unknown };
        return Boolean(j.openapi);
      } catch {
        return false;
      }
    },
  },
  {
    id: 'toggle-auth',
    product: 'Toggle',
    name: 'Authentication',
    description: 'Clerk sign-in and session verification',
    url: 'https://toggle.x1991labs.com/sign-in',
    validate: (res) => res.status === 200,
  },
];

function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function pruneOldDays(days: Record<string, DailyBucket>, nowMs: number): Record<string, DailyBucket> {
  const cutoff = utcDateKey(nowMs - (DAYS_TO_KEEP + 2) * 86_400_000);
  const out: Record<string, DailyBucket> = {};
  for (const [k, v] of Object.entries(days)) {
    if (k >= cutoff) out[k] = v;
  }
  return out;
}

async function probeService(def: ServiceDefinition, nowMs: number): Promise<{
  id: string;
  status: ServiceStatus;
  latencyMs: number;
  error?: string;
}> {
  const start = Date.now();
  try {
    const res = await fetch(def.url, {
      method: 'GET',
      headers: {
        'User-Agent': 'x1991-status/1.0 (+https://status.x1991labs.com)',
        Accept: 'application/json,text/html,*/*',
      },
      signal: AbortSignal.timeout(8_000),
    });
    const text = await res.text();
    const latencyMs = Math.max(1, Date.now() - start);
    const valid = def.validate(res, text);
    if (!valid) {
      return {
        id: def.id,
        status: 'outage',
        latencyMs,
        error: `HTTP ${res.status}`,
      };
    }
    return {
      id: def.id,
      status: latencyMs > DEGRADED_LATENCY_MS ? 'degraded' : 'operational',
      latencyMs,
    };
  } catch (err) {
    return {
      id: def.id,
      status: 'outage',
      latencyMs: Math.max(1, Date.now() - start),
      error: err instanceof Error ? err.message : 'Request failed',
    };
  }
}

async function shipDatadogAlert(
  env: Env,
  results: Array<{ id: string; status: ServiceStatus; latencyMs: number; error?: string }>,
): Promise<void> {
  const apiKey = env.DD_API_KEY?.trim();
  if (!apiKey) return;
  const unhealthy = results.filter((r) => r.status !== 'operational');
  if (unhealthy.length === 0) return;
  const site = (env.DD_SITE || 'datadoghq.com').trim();
  const hasOutage = unhealthy.some((r) => r.status === 'outage');
  try {
    await fetch(`https://http-intake.logs.${site}/api/v2/logs`, {
      method: 'POST',
      headers: {
        'DD-API-KEY': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        {
          ddsource: 'cloudflare-workers',
          service: 'x1991-status',
          ddtags: 'env:production,product:status',
          status: hasOutage ? 'error' : 'warn',
          message: `Status check alert: ${unhealthy.map((u) => `${u.id}=${u.status} (${u.latencyMs}ms${u.error ? `, ${u.error}` : ''})`).join('; ')}`,
          unhealthy,
        },
      ]),
    });
  } catch {
    /* alerting must not break status endpoint */
  }
}

async function runChecks(env: Env, ctx?: ExecutionContext): Promise<StoredState> {
  const nowMs = Date.now();
  const today = utcDateKey(nowMs);
  const rawPrev = await env.STATUS_KV.get(STATE_KEY);
  let prev: StoredState = { updatedAt: 0, services: {} };
  if (rawPrev) {
    try {
      const parsed = JSON.parse(rawPrev) as StoredState;
      if (parsed && typeof parsed.services === 'object') prev = parsed;
    } catch {
      /* ignore corrupt snapshot */
    }
  }

  const results = await Promise.all(SERVICES.map((def) => probeService(def, nowMs)));
  const nextServices: Record<string, ServiceState> = {};

  for (const res of results) {
    const prevSvc = prev.services[res.id];
    const days = pruneOldDays(prevSvc?.days ? { ...prevSvc.days } : {}, nowMs);
    const cur = days[today] ?? { checks: 0, ok: 0, degraded: 0, failed: 0, sumLatencyMs: 0 };
    days[today] = {
      checks: cur.checks + 1,
      ok: cur.ok + (res.status === 'operational' ? 1 : 0),
      degraded: cur.degraded + (res.status === 'degraded' ? 1 : 0),
      failed: cur.failed + (res.status === 'outage' ? 1 : 0),
      sumLatencyMs: cur.sumLatencyMs + res.latencyMs,
    };

    nextServices[res.id] = {
      status: res.status,
      latencyMs: res.latencyMs,
      checkedAt: nowMs,
      ...(res.error ? { error: res.error } : {}),
      days,
    };
  }

  const nextState: StoredState = { updatedAt: nowMs, services: nextServices };
  await env.STATUS_KV.put(STATE_KEY, JSON.stringify(nextState));

  if (ctx) {
    ctx.waitUntil(shipDatadogAlert(env, results));
  } else {
    await shipDatadogAlert(env, results);
  }

  return nextState;
}

async function loadOrRefreshState(env: Env, ctx: ExecutionContext): Promise<{
  state: StoredState;
  incidents: IncidentEntry[];
}> {
  const [rawState, rawIncidents] = await Promise.all([
    env.STATUS_KV.get(STATE_KEY),
    env.STATUS_KV.get(INCIDENTS_KEY),
  ]);

  let state: StoredState | null = null;
  if (rawState) {
    try {
      state = JSON.parse(rawState) as StoredState;
    } catch {
      state = null;
    }
  }

  if (!state || Date.now() - state.updatedAt > STALE_MS) {
    state = await runChecks(env, ctx);
  }

  let incidents: IncidentEntry[] = [];
  if (rawIncidents) {
    try {
      const parsed = JSON.parse(rawIncidents);
      if (Array.isArray(parsed)) incidents = parsed as IncidentEntry[];
    } catch {
      incidents = [];
    }
  }

  return { state, incidents };
}

function overallStatus(state: StoredState): ServiceStatus {
  const statuses = SERVICES.map((s) => state.services[s.id]?.status ?? 'operational');
  if (statuses.includes('outage')) return 'outage';
  if (statuses.includes('degraded')) return 'degraded';
  return 'operational';
}

function uptimePct(svc: ServiceState | undefined): string {
  if (!svc) return '100.00';
  let checks = 0;
  let passed = 0;
  for (const day of Object.values(svc.days)) {
    checks += day.checks;
    passed += day.ok + day.degraded;
  }
  if (checks === 0) return '100.00';
  return ((passed / checks) * 100).toFixed(2);
}

function buildApiPayload(state: StoredState, incidents: IncidentEntry[]) {
  const overall = overallStatus(state);
  return {
    ok: overall !== 'outage',
    overall,
    updatedAt: new Date(state.updatedAt).toISOString(),
    services: SERVICES.map((def) => {
      const st = state.services[def.id];
      return {
        id: def.id,
        product: def.product,
        name: def.name,
        description: def.description,
        status: st?.status ?? 'operational',
        latencyMs: st?.latencyMs ?? null,
        uptime90dPct: Number(uptimePct(st)),
        checkedAt: st ? new Date(st.checkedAt).toISOString() : null,
        error: st?.error ?? null,
      };
    }),
    incidents,
  };
}

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderStatusHtml(state: StoredState, incidents: IncidentEntry[]): string {
  const overall = overallStatus(state);
  const nowMs = state.updatedAt || Date.now();
  const checkedIso = new Date(nowMs).toISOString();

  const bannerTitle =
    overall === 'operational'
      ? 'All systems operational'
      : overall === 'degraded'
        ? 'Partial performance degradation'
        : 'Service disruption detected';

  const bannerTone =
    overall === 'operational'
      ? { dot: '#1E7E34', bg: 'rgba(30, 126, 52, 0.10)', border: 'rgba(30, 126, 52, 0.28)', text: '#1E7E34' }
      : overall === 'degraded'
        ? { dot: '#B45309', bg: 'rgba(247, 165, 1, 0.14)', border: 'rgba(247, 165, 1, 0.42)', text: '#9A5B00' }
        : { dot: '#DC2626', bg: 'rgba(220, 38, 38, 0.10)', border: 'rgba(220, 38, 38, 0.30)', text: '#B91C1C' };

  const dayKeys: string[] = [];
  for (let i = DAYS_TO_KEEP - 1; i >= 0; i--) {
    dayKeys.push(utcDateKey(nowMs - i * 86_400_000));
  }

  const cardsHtml = SERVICES.map((def) => {
    const st = state.services[def.id];
    const status = st?.status ?? 'operational';
    const pct = uptimePct(st);
    const badgeColor =
      status === 'operational' ? '#1E7E34' : status === 'degraded' ? '#B45309' : '#DC2626';
    const badgeLabel =
      status === 'operational' ? 'Operational' : status === 'degraded' ? 'Degraded' : 'Outage';

    const bars = dayKeys
      .map((day) => {
        const b = st?.days[day];
        if (!b || b.checks === 0) {
          return `<span class="bar bar-empty" title="${day}: No checks recorded yet"></span>`;
        }
        const dayOkPct = (((b.ok + b.degraded) / b.checks) * 100).toFixed(1);
        const avgMs = Math.round(b.sumLatencyMs / b.checks);
        const cls = b.failed > 0 ? (b.ok === 0 ? 'bar-outage' : 'bar-degraded') : b.degraded > 0 ? 'bar-degraded' : 'bar-ok';
        return `<span class="bar ${cls}" title="${day}: ${dayOkPct}% (${b.checks} checks, avg ${avgMs}ms)"></span>`;
      })
      .join('');

    return `
      <div class="service-row">
        <div class="service-top">
          <div>
            <div class="service-name">${esc(def.name)}</div>
            <div class="service-desc">${esc(def.description)}</div>
          </div>
          <div class="service-meta">
            <span class="latency mono">${st ? `${st.latencyMs} ms` : 'pending'}</span>
            <span class="status-pill" style="color:${badgeColor}">
              <span class="dot" style="background:${badgeColor}"></span>
              ${badgeLabel}
            </span>
          </div>
        </div>
        <div class="bars" aria-label="90 day uptime">${bars}</div>
        <div class="bars-legend">
          <span>90 days ago</span>
          <span class="mono">${pct}% uptime</span>
          <span>Today</span>
        </div>
      </div>
    `;
  }).join('');

  const incidentsHtml =
    incidents.length === 0
      ? `<div class="empty-incidents">No active or recent incidents in the last 90 days.</div>`
      : incidents
          .map(
            (inc) => `
          <div class="incident">
            <div class="incident-head">
              <strong>${esc(inc.title)}</strong>
              <span class="mono incident-tag">${esc(inc.status)} / ${esc(inc.impact)}</span>
            </div>
            <p>${esc(inc.summary)}</p>
            <div class="incident-date mono">${esc(inc.createdAt)}</div>
          </div>
        `,
          )
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="refresh" content="60" />
  <title>x1991 Labs Status</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=Source+Code+Pro:wght@400;500;600&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #eeefe9;
      --surface: #e5e7e0;
      --card: #ffffff;
      --ink: #151515;
      --muted: #5a5b57;
      --border: #d8d9d0;
      --shadow: #d8d9d0;
      --empty-bar: #e3e4dc;
      --amber: #f7a501;
    }
    html[data-theme="dark"] {
      --bg: #151515;
      --surface: #1d1f27;
      --card: #1d1f27;
      --ink: #eeefe9;
      --muted: #a1a39b;
      --border: #323540;
      --shadow: #0a0b0e;
      --empty-bar: #2c2f3a;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      background: var(--bg);
      color: var(--ink);
      font-family: 'IBM Plex Sans', -apple-system, BlinkMacSystemFont, sans-serif;
      -webkit-font-smoothing: antialiased;
      display: flex;
      flex-direction: column;
    }
    .mono { font-family: 'Source Code Pro', ui-monospace, monospace; }
    .wrap { width: 100%; max-width: 880px; margin: 0 auto; padding: 0 20px; }
    header {
      border-bottom: 1px solid var(--border);
      background: color-mix(in srgb, var(--bg) 92%, transparent);
    }
    .head-row {
      height: 60px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      text-decoration: none;
      color: var(--ink);
      font-weight: 700;
      font-size: 15.5px;
      letter-spacing: -0.02em;
    }
    .head-actions { display: flex; align-items: center; gap: 10px; }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 34px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--ink);
      font: 600 13px/1 'IBM Plex Sans', sans-serif;
      text-decoration: none;
      cursor: pointer;
    }
    .btn:hover { opacity: 0.85; }
    main { flex: 1; padding: 36px 0 56px; }
    .banner {
      border: 1px solid ${bannerTone.border};
      background: ${bannerTone.bg};
      border-radius: 10px;
      padding: 18px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 24px;
    }
    .banner-left { display: flex; align-items: center; gap: 12px; }
    .banner-dot { width: 12px; height: 12px; border-radius: 999px; background: ${bannerTone.dot}; flex-shrink: 0; }
    .banner h1 { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.02em; color: var(--ink); }
    .banner-time { font-size: 12px; color: var(--muted); }
    .sheet {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 10px;
      box-shadow: 0 2px 0 var(--shadow);
      overflow: hidden;
      margin-bottom: 24px;
    }
    .sheet-head {
      padding: 14px 20px;
      border-bottom: 1px solid var(--border);
      background: var(--surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .sheet-head h2 { margin: 0; font-size: 14px; font-weight: 700; letter-spacing: -0.01em; }
    .sheet-head span { font-size: 12px; color: var(--muted); }
    .service-row { padding: 18px 20px; border-bottom: 1px solid var(--border); }
    .service-row:last-child { border-bottom: 0; }
    .service-top { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
    .service-name { font-size: 15px; font-weight: 600; color: var(--ink); }
    .service-desc { font-size: 12.5px; color: var(--muted); margin-top: 2px; }
    .service-meta { display: flex; align-items: center; gap: 12px; }
    .latency { font-size: 12.5px; color: var(--muted); }
    .status-pill { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; }
    .dot { width: 8px; height: 8px; border-radius: 999px; display: inline-block; }
    .bars {
      display: grid;
      grid-template-columns: repeat(90, minmax(0, 1fr));
      gap: 2px;
      height: 24px;
    }
    .bar { border-radius: 2px; background: var(--empty-bar); transition: opacity 120ms ease; }
    .bar:hover { opacity: 0.72; }
    .bar-ok { background: #1E7E34; }
    .bar-degraded { background: #F7A501; }
    .bar-outage { background: #DC2626; }
    .bars-legend {
      margin-top: 6px;
      display: flex;
      justify-content: space-between;
      font-size: 11.5px;
      color: var(--muted);
    }
    .empty-incidents { padding: 20px; font-size: 13.5px; color: var(--muted); }
    .incident { padding: 16px 20px; border-bottom: 1px solid var(--border); }
    .incident:last-child { border-bottom: 0; }
    .incident-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-bottom: 6px; font-size: 14px; }
    .incident-tag { font-size: 12px; color: var(--muted); }
    .incident p { margin: 0 0 6px; font-size: 13.5px; color: var(--muted); }
    .incident-date { font-size: 11.5px; color: var(--muted); }
    footer {
      border-top: 1px solid var(--border);
      padding: 20px 0;
      font-size: 13px;
      color: var(--muted);
    }
    .foot-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
    .foot-links { display: flex; gap: 18px; }
    .foot-links a { color: var(--muted); text-decoration: none; }
    .foot-links a:hover { text-decoration: underline; }
    @media (max-width: 540px) {
      .bars { gap: 1px; height: 20px; }
      .banner h1 { font-size: 18px; }
    }
  </style>
  <script>
    (function () {
      try {
        var saved = localStorage.getItem('x1991-status-theme');
        var dark = saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      } catch (e) {}
    })();
  </script>
</head>
<body>
  <header>
    <div class="wrap head-row">
      <a href="https://status.x1991labs.com" class="brand">
        <svg width="20" height="20" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <rect width="32" height="32" rx="7" fill="currentColor" />
          <rect x="6" y="10" width="20" height="12" rx="6" stroke="#eeefe9" stroke-width="2.4" />
          <circle cx="20" cy="16" r="3.4" fill="#F7A501" />
        </svg>
        <span>x1991 Labs Status</span>
      </a>
      <div class="head-actions">
        <button id="theme-toggle" type="button" class="btn">Theme</button>
        <a href="https://toggle.x1991labs.com" class="btn">Open Toggle</a>
      </div>
    </div>
  </header>

  <main>
    <div class="wrap">
      <section class="banner">
        <div class="banner-left">
          <span class="banner-dot" aria-hidden="true"></span>
          <h1>${esc(bannerTitle)}</h1>
        </div>
        <div class="banner-time mono">Checked ${esc(checkedIso)}</div>
      </section>

      <section class="sheet">
        <div class="sheet-head">
          <h2>Toggle</h2>
          <span>toggle.x1991labs.com</span>
        </div>
        ${cardsHtml}
      </section>

      <section class="sheet">
        <div class="sheet-head">
          <h2>Incidents</h2>
          <span>Last 90 days</span>
        </div>
        ${incidentsHtml}
      </section>
    </div>
  </main>

  <footer>
    <div class="wrap foot-row">
      <span>Live checks run every 5 minutes on Cloudflare Workers.</span>
      <div class="foot-links">
        <a href="/api/status">JSON API</a>
        <a href="https://toggle.x1991labs.com">Toggle</a>
        <a href="https://x1991labs.com">x1991labs.com</a>
      </div>
    </div>
  </footer>

  <script>
    (function () {
      var btn = document.getElementById('theme-toggle');
      if (!btn) return;
      function syncLabel() {
        btn.textContent = document.documentElement.dataset.theme === 'dark' ? 'Light mode' : 'Dark mode';
      }
      syncLabel();
      btn.addEventListener('click', function () {
        var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.dataset.theme = next;
        try { localStorage.setItem('x1991-status-theme', next); } catch (e) {}
        syncLabel();
      });
    })();
  </script>
</body>
</html>`;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/health') {
      return Response.json(
        { ok: true, service: 'x1991-status' },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }

    if (pathname === '/api/status') {
      const { state, incidents } = await loadOrRefreshState(env, ctx);
      const payload = buildApiPayload(state, incidents);
      return Response.json(payload, {
        status: payload.ok ? 200 : 503,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Cache-Control': 'public, max-age=30',
        },
      });
    }

    if (pathname === '/' || pathname === '') {
      const { state, incidents } = await loadOrRefreshState(env, ctx);
      return new Response(renderStatusHtml(state, incidents), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=30',
        },
      });
    }

    return new Response('Not found', { status: 404 });
  },

  async scheduled(_controller: unknown, env: Env, ctx: ExecutionContext): Promise<void> {
    await runChecks(env, ctx);
  },
};
