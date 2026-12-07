import { liveBillingAllowed, resolveGates, sdkDeliveryEnabled, type Gate } from './gates.ts';

export const PRODUCT = 'toggle';

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

const str = (name: string): string | null => {
  const raw = process.env[name]?.trim();
  return raw ? raw : null;
};

function choice<T extends string>(name: string, allowed: readonly T[]): T | null {
  const raw = str(name)?.toLowerCase();
  if (!raw) return null;
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new Error(`${name} must be one of: ${allowed.join(', ')}`);
  }
  return raw as T;
}

function quota(name: string, fallback: number | null): number | null {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'unlimited' || raw === 'none') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

export const config = {
  get isProduction(): boolean {
    return process.env.NODE_ENV === 'production';
  },
  get isWorkers(): boolean {
    return typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers';
  },
  get localPreview(): boolean {
    return process.env.TOGGLE_LOCAL_PREVIEW === '1';
  },
  get isStrictProduction(): boolean {
    return this.isProduction && !this.localPreview;
  },
  get gates(): Record<Gate, boolean> {
    return resolveGates(process.env);
  },

  // ---- database ----
  get databaseUrl(): string | null {
    return str('DATABASE_URL');
  },
  get pgliteDir(): string {
    const raw = str('TOGGLE_PGLITE_DIR');
    if (raw === 'memory://' || (!raw && process.env.NODE_ENV === 'test')) return 'memory://';
    return raw ?? 'data/pglite';
  },
  get pgliteModule(): string {
    return str('TOGGLE_PGLITE_MODULE') ?? ['@electric-sql', 'pglite'].join('/');
  },
  get dbPoolMax(): number {
    return Math.max(1, int('TOGGLE_DB_POOL_MAX', 5));
  },
  get dbSsl(): 'verify' | 'require' | 'disable' {
    return choice('TOGGLE_DB_SSL', ['verify', 'require', 'disable'] as const) ?? (str('DATABASE_CA_CERT') ? 'verify' : 'require');
  },
  get dbCaCert(): string | null {
    return str('DATABASE_CA_CERT');
  },

  // ---- identity ----
  get authMode(): 'clerk' | 'local' {
    const raw = choice('TOGGLE_AUTH', ['clerk', 'local'] as const);
    const mode = raw ?? (str('CLERK_SECRET_KEY') ? 'clerk' : 'local');
    if (mode === 'local' && this.isStrictProduction) {
      throw new Error('Local development identities are refused in production: configure Clerk (CLERK_SECRET_KEY)');
    }
    if (mode === 'clerk' && this.isProduction && !str('CLERK_SECRET_KEY')) {
      throw new Error('TOGGLE_AUTH=clerk requires CLERK_SECRET_KEY');
    }
    return mode;
  },
  get clerkWebhookSecret(): string | null {
    return str('CLERK_WEBHOOK_SIGNING_SECRET');
  },
  get devSessionSecret(): string | null {
    return str('TOGGLE_DEV_SESSION_SECRET');
  },

  // ---- application ----
  get appUrl(): string | null {
    const raw = str('TOGGLE_APP_URL');
    if (!raw) return null;
    try {
      return new URL(raw).origin;
    } catch {
      return null;
    }
  },
  get signingSecret(): string {
    const raw = str('TOGGLE_SIGNING_SECRET');
    if (raw) return raw;
    if (this.isStrictProduction) {
      throw new Error('TOGGLE_SIGNING_SECRET is required in production');
    }
    return 'toggle-development-signing-secret-not-for-production';
  },
  get trustedProxyHops(): number {
    return int('TOGGLE_TRUSTED_PROXY_HOPS', 1);
  },
  get cronSecret(): string | null {
    return str('CRON_SECRET');
  },
  get sdkDeliveryEnabled(): boolean {
    return sdkDeliveryEnabled(process.env);
  },

  // ---- ruleset store ----
  get rulesetStoreMode(): 'kv' | 'memory' {
    return choice('RULESET_STORE', ['kv', 'memory'] as const) ?? (this.isWorkers ? 'kv' : 'memory');
  },

  // ---- billing ----
  get billingProvider(): 'stripe' | 'local' | 'none' {
    const explicit = choice('BILLING_PROVIDER', ['stripe', 'local', 'none'] as const);
    const mode = explicit ?? (str('STRIPE_SECRET_KEY') ? 'stripe' : this.isStrictProduction ? 'none' : 'local');
    if (mode === 'local' && this.isStrictProduction) return 'none';
    return mode;
  },
  stripe: {
    get secretKey(): string | null {
      return str('STRIPE_SECRET_KEY');
    },
    get webhookSecret(): string | null {
      return str('STRIPE_WEBHOOK_SECRET');
    },
    get pricePro(): string | null {
      return str('STRIPE_PRICE_PRO');
    },
    get priceTeam(): string | null {
      return str('STRIPE_PRICE_TEAM');
    },
    /** Metered price for Team evaluations, attached to the meter below. Unset: Team bills seats only. */
    get priceTeamEvaluations(): string | null {
      return str('STRIPE_PRICE_TEAM_EVALUATIONS');
    },
    /** The event_name of the Stripe billing meter that counts Team evaluations. */
    get meterEventName(): string {
      return str('STRIPE_METER_EVENT') ?? 'toggle_evaluations';
    },
    get apiBase(): string {
      return str('STRIPE_API_BASE') ?? 'https://api.stripe.com';
    },
    get apiVersion(): string {
      return str('STRIPE_API_VERSION') ?? '2025-02-24.acacia';
    },
    get allowLive(): boolean {
      return liveBillingAllowed(process.env);
    },
  },

  // ---- email & analytics ----
  get emailProvider(): 'resend' | 'local' {
    return choice('EMAIL_PROVIDER', ['resend', 'local'] as const) ?? (str('RESEND_API_KEY') && this.isStrictProduction ? 'resend' : 'local');
  },
  get resendApiKey(): string | null {
    return str('RESEND_API_KEY');
  },
  get emailFrom(): string {
    return str('TOGGLE_EMAIL_FROM') ?? 'Toggle <notifications@mail.x1991labs.com>';
  },
  get posthogKey(): string | null {
    return str('POSTHOG_KEY');
  },
  get posthogHost(): string {
    return str('POSTHOG_HOST') ?? 'https://us.i.posthog.com';
  },

  // ---- limits ----
  limits: {
    jsonBodyBytes: int('TOGGLE_JSON_BODY_BYTES', 1024 * 1024),
  },

  // ---- plan quotas ----
  quotas: {
    free: {
      projects: quota('TOGGLE_QUOTA_FREE_PROJECTS', 1),
      environmentsPerProject: quota('TOGGLE_QUOTA_FREE_ENVS', 2),
      activeFlags: quota('TOGGLE_QUOTA_FREE_FLAGS', 10),
      monthlyEvaluations: quota('TOGGLE_QUOTA_FREE_EVALS', 100_000),
      auditRetentionDays: quota('TOGGLE_QUOTA_FREE_RETENTION_DAYS', 7),
    },
    pro: {
      projects: quota('TOGGLE_QUOTA_PRO_PROJECTS', null),
      environmentsPerProject: quota('TOGGLE_QUOTA_PRO_ENVS', null),
      activeFlags: quota('TOGGLE_QUOTA_PRO_FLAGS', null),
      monthlyEvaluations: quota('TOGGLE_QUOTA_PRO_EVALS', 1_000_000),
      auditRetentionDays: quota('TOGGLE_QUOTA_PRO_RETENTION_DAYS', 90),
    },
    team: {
      projects: quota('TOGGLE_QUOTA_TEAM_PROJECTS', null),
      environmentsPerProject: quota('TOGGLE_QUOTA_TEAM_ENVS', null),
      activeFlags: quota('TOGGLE_QUOTA_TEAM_FLAGS', null),
      monthlyEvaluations: quota('TOGGLE_QUOTA_TEAM_EVALS', 5_000_000),
      auditRetentionDays: quota('TOGGLE_QUOTA_TEAM_RETENTION_DAYS', 365),
    },
    /** What Team pays per million evaluations above its monthly allowance, in cents. Must match the Stripe price. */
    teamOverageCentsPerMillion: quota('TOGGLE_TEAM_OVERAGE_CENTS_PER_MILLION', 200) ?? 200,
  },
};
