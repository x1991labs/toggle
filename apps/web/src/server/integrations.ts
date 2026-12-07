import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { AuthContext, OrgAccess } from './access.ts';
import { recordAudit } from './audit.ts';
import { runInBackground } from './background.ts';
import { derivedSecret, hmacHex, randomToken, safeEqual } from './crypto.ts';
import { exec, jsonb, maybeOne, one, query } from './db.ts';
import { config } from './env.ts';
import { badRequest, notFound } from './errors.ts';
import { newId } from './ids.ts';
import { assertSlackWebhookUrl, assertWebhookUrl, isSlackWebhookUrl, maskSlackUrl, webhookUrlProblem } from './url-guard.ts';

// ---- constants ----------------------------------------------------------------

export const INTEGRATION_KINDS = ['webhook', 'slack'] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

export const EVENT_GROUPS = ['flags', 'segments', 'environments'] as const;
export type EventGroup = (typeof EVENT_GROUPS)[number];
export type EventFilter = 'all' | EventGroup;

export const DELIVERY_TIMEOUT_MS = 5_000;
export const MAX_ATTEMPTS = 5;
/** Wait before attempt 2, 3, 4 and 5. */
export const RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000] as const;
export const AUTO_DISABLE_AFTER = 20;
export const DELIVERIES_SHOWN = 20;
const DELIVERIES_KEPT = 50;
const USER_AGENT = 'Toggle-Webhooks/1.0';

// ---- event routing ------------------------------------------------------------

/** Which filter group an audit resource type belongs to, if any. */
export function eventGroupFor(resourceType: string): EventGroup | null {
  if (resourceType === 'flag' || resourceType === 'flag_config') return 'flags';
  if (resourceType === 'segment') return 'segments';
  if (resourceType === 'environment' || resourceType === 'sdk_key') return 'environments';
  return null;
}

export function matchesEventFilter(events: readonly string[], resourceType: string): boolean {
  // Changes to integrations themselves are never sent anywhere.
  if (resourceType === 'integration') return false;
  if (events.includes('all')) return true;
  const group = eventGroupFor(resourceType);
  return group !== null && events.includes(group);
}

// ---- secrets at rest ------------------------------------------------------------

function sealKey(): Buffer {
  return derivedSecret('integration-secrets');
}

export function sealSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

export function openSecret(sealed: string): string {
  const [version, iv, tag, ct] = sealed.split(':');
  if (version !== 'v1' || !iv || !tag || ct === undefined) throw new Error('Unreadable sealed secret');
  const decipher = createDecipheriv('aes-256-gcm', sealKey(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
}

// ---- signatures -----------------------------------------------------------------

/** `X-Toggle-Signature` value: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export function signatureHeader(secret: string, body: string, timestampSeconds = Math.floor(Date.now() / 1000)): string {
  return `t=${timestampSeconds},v1=${hmacHex(secret, `${timestampSeconds}.${body}`)}`;
}

/** Reference verifier (what receivers should do), used by tests and documented in docs/webhooks.md. */
export function verifySignatureHeader(
  secret: string,
  body: string,
  header: string,
  options: { toleranceSeconds?: number; nowSeconds?: number } = {},
): boolean {
  const parts = Object.fromEntries(
    header.split(',').map((kv) => {
      const i = kv.indexOf('=');
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1) return false;
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (options.toleranceSeconds ?? 300)) return false;
  return safeEqual(hmacHex(secret, `${t}.${body}`), parts.v1);
}

// ---- payloads -------------------------------------------------------------------

export interface NotificationEvent {
  id: string;
  type: string;
  createdAt: string;
  org: { id: string; slug: string; name: string };
  project: { id: string; slug: string; name: string } | null;
  environment?: { id: string; key: string; name: string };
  actor: { email: string };
  summary: string;
  resource: { type: string; id: string; key?: string };
  before?: unknown;
  after?: unknown;
}

export interface AuditRecordForNotify {
  id: string;
  orgId: string;
  projectId: string | null;
  environmentId: string | null;
  actorId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  summary: string;
  before?: unknown;
  after?: unknown;
  createdAt: number;
}

interface EventContext {
  event: NotificationEvent;
  actorName: string;
}

function pickString(source: unknown, field: string): string | undefined {
  if (source && typeof source === 'object' && field in source) {
    const v = (source as Record<string, unknown>)[field];
    return typeof v === 'string' && v ? v : undefined;
  }
  return undefined;
}

export function appBaseUrl(): string {
  return config.appUrl ?? (config.isStrictProduction ? 'https://toggle.x1991labs.com' : 'http://localhost:3000');
}

async function buildEvent(record: AuditRecordForNotify): Promise<EventContext> {
  const [org, project, environment, user] = await Promise.all([
    maybeOne<{ id: string; slug: string; name: string }>('SELECT id, slug, name FROM x1991.organizations WHERE id = $1', [
      record.orgId,
    ]),
    record.projectId
      ? maybeOne<{ id: string; slug: string; name: string }>('SELECT id, slug, name FROM toggle.projects WHERE id = $1', [
          record.projectId,
        ])
      : Promise.resolve(undefined),
    record.environmentId
      ? maybeOne<{ id: string; key: string; name: string }>('SELECT id, key, name FROM toggle.environments WHERE id = $1', [
          record.environmentId,
        ])
      : Promise.resolve(undefined),
    maybeOne<{ name: string; email: string }>('SELECT name, email FROM x1991.users WHERE id = $1', [record.actorId]),
  ]);

  const baseId = record.resourceId.split(':')[0] ?? record.resourceId;
  let key: string | undefined;
  if (record.resourceType === 'flag' || record.resourceType === 'flag_config') {
    key = (await maybeOne<{ key: string }>('SELECT key FROM toggle.flags WHERE id = $1', [baseId]))?.key;
  } else if (record.resourceType === 'segment') {
    key = (await maybeOne<{ key: string }>('SELECT key FROM toggle.segments WHERE id = $1', [baseId]))?.key;
  }
  key ??= pickString(record.after, 'key') ?? pickString(record.before, 'key');

  // A deleted environment is gone by now; fall back to what the audit entry captured.
  let env = environment;
  if (!env && record.environmentId) {
    const snap = record.before ?? record.after;
    const envKey = pickString(snap, 'key');
    if (record.resourceType === 'environment' && envKey) {
      env = { id: record.environmentId, key: envKey, name: pickString(snap, 'name') ?? envKey };
    }
  }

  const email = record.actorEmail || user?.email || '';
  const event: NotificationEvent = {
    id: record.id,
    type: record.action,
    createdAt: new Date(record.createdAt).toISOString(),
    org: org ?? { id: record.orgId, slug: '', name: '' },
    project: project ?? null,
    ...(env ? { environment: env } : {}),
    actor: { email },
    summary: record.summary,
    resource: { type: record.resourceType, id: baseId, ...(key ? { key } : {}) },
    ...(record.before !== undefined ? { before: record.before } : {}),
    ...(record.after !== undefined ? { after: record.after } : {}),
  };
  const actorName = user?.name?.trim() || (email ? email.split('@')[0]! : 'Someone');
  return { event, actorName };
}

// ---- Slack ----------------------------------------------------------------------

function slackEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function pickFlag(source: unknown, field: string): boolean {
  return Boolean(source && typeof source === 'object' && (source as Record<string, unknown>)[field] === true);
}

/** "Sam’s", or "a teammate’s" when the name is missing. */
function possessive(name: string | undefined): string {
  return name ? `${slackEscape(name)}’s` : 'a teammate’s';
}

export function flagUrl(event: NotificationEvent, base = appBaseUrl()): string | null {
  if (!event.project || (event.resource.type !== 'flag' && event.resource.type !== 'flag_config')) return null;
  const flagRef = event.resource.key ?? event.resource.id;
  return `${base}/app/projects/${encodeURIComponent(event.project.slug)}/flags/${encodeURIComponent(flagRef)}`;
}

/** The Slack message for an event: readable text with a link to the flag. */
export function formatSlackMessage(
  event: NotificationEvent,
  options: { actorName: string; appUrl?: string },
): { text: string; blocks: unknown[] } {
  const who = slackEscape(options.actorName);
  const env = event.environment ? ` in *${slackEscape(event.environment.name)}*` : '';
  const inProject = event.project ? ` in *${slackEscape(event.project.name)}*` : '';
  const label = slackEscape(event.resource.key ?? event.resource.id);
  const url = flagUrl(event, options.appUrl ?? appBaseUrl());
  const flag = url ? `*<${url}|${label}>*` : `*${label}*`;
  const envName = slackEscape(
    event.environment?.name ?? pickString(event.after, 'name') ?? pickString(event.before, 'name') ?? label,
  );

  let text: string;
  switch (event.type) {
    case 'flag.enabled':
      text = `${who} turned ${flag} on${env}`;
      break;
    case 'flag.disabled':
      text = pickFlag(event.after, 'kill_switch')
        ? `${who} turned ${flag} off${env} without review (kill switch)`
        : `${who} turned ${flag} off${env}`;
      break;
    case 'change_request.created':
      text = `${who} asked for a review: ${slackEscape(pickString(event.after, 'verb') ?? 'change')} ${flag}${env}`;
      break;
    case 'change_request.approved':
      text = `${who} approved ${possessive(pickString(event.after, 'requesterName'))} change to ${flag}${env}. It’s live now.`;
      break;
    case 'change_request.rejected': {
      const comment = pickString(event.after, 'comment');
      text = `${who} rejected ${possessive(pickString(event.after, 'requesterName'))} change to ${flag}${env}${comment ? `: “${slackEscape(comment)}”` : ''}`;
      break;
    }
    case 'change_request.cancelled':
      text = `${who} withdrew their change to ${flag}${env}`;
      break;
    case 'change_request.stale':
      text = `${possessive(pickString(event.after, 'requesterName'))} change to ${flag}${env} wasn’t applied: ${slackEscape(event.environment?.name ?? 'the environment')} changed after it was made. It needs to be submitted again.`;
      break;
    case 'change_request.failed':
      text = `${who} approved ${possessive(pickString(event.after, 'requesterName'))} change to ${flag}${env}, but it couldn’t be applied${pickString(event.after, 'error') ? `: ${slackEscape(pickString(event.after, 'error')!)}` : ''}`;
      break;
    case 'flag_config.updated':
      text = `${who} changed targeting for ${flag}${env}`;
      break;
    case 'flag.created':
      text = `${who} created flag ${flag}${inProject}`;
      break;
    case 'flag.updated':
      text = `${who} edited flag ${flag}`;
      break;
    case 'flag.archived':
      text = `${who} archived flag *${label}*`;
      break;
    case 'flag.restored':
      text = `${who} restored flag ${flag}`;
      break;
    case 'segment.created':
    case 'segment.updated':
    case 'segment.deleted':
      text = `${who} ${event.type.split('.')[1]} segment *${label}*${env}`;
      break;
    case 'environment.created':
      text = `${who} created environment *${envName}*${inProject}`;
      break;
    case 'environment.updated':
      text = `${who} updated environment *${envName}*${inProject}`;
      break;
    case 'environment.deleted':
      text = `${who} deleted environment *${envName}*${inProject}`;
      break;
    case 'sdk_key.created':
      text = `${who} created an SDK key${env}`;
      break;
    case 'sdk_key.revoked':
      text = `${who} revoked an SDK key${env}`;
      break;
    case 'integration.test':
      text = `Test message from Toggle. Changes in *${slackEscape(event.org.name || 'your workspace')}* will be posted here.`;
      break;
    default:
      text = `${who}: ${slackEscape(event.summary)}`;
  }

  const context = [event.project?.name, event.org.name].filter(Boolean).map((s) => slackEscape(s!)).join(' · ');
  const blocks: unknown[] = [{ type: 'section', text: { type: 'mrkdwn', text } }];
  if (context) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: context }] });
  return { text, blocks };
}

// ---- storage --------------------------------------------------------------------

export interface IntegrationDto {
  id: string;
  kind: IntegrationKind;
  description: string;
  url: string;
  secret_prefix: string | null;
  events: EventFilter[];
  project_id: string | null;
  enabled: boolean;
  disabled_reason: 'manual' | 'failures' | null;
  disabled_at: number | null;
  consecutive_failures: number;
  last_delivery_at: number | null;
  last_success_at: number | null;
  created_at: number;
  updated_at: number;
}

interface IntegrationRow extends IntegrationDto {
  org_id: string;
  target_enc: string | null;
  secret_enc: string | null;
}

export interface DeliveryDto {
  id: string;
  integration_id: string;
  event_id: string;
  event_type: string;
  summary: string;
  status: 'pending' | 'succeeded' | 'retrying' | 'failed';
  attempts: number;
  response_status: number | null;
  response_body: string | null;
  duration_ms: number | null;
  error: string | null;
  next_attempt_at: number | null;
  manual: boolean;
  created_at: number;
  updated_at: number;
}

const PUBLIC_COLUMNS = `id, kind, description, url, secret_prefix, events, project_id, enabled, disabled_reason, disabled_at,
  consecutive_failures, last_delivery_at, last_success_at, created_at, updated_at`;
const DELIVERY_COLUMNS = `id, integration_id, event_id, event_type, summary, status, attempts, response_status, response_body,
  duration_ms, error, next_attempt_at, manual, created_at, updated_at`;

export async function listIntegrations(
  orgId: string,
): Promise<Array<IntegrationDto & { last_status: DeliveryDto['status'] | null }>> {
  return query(
    `SELECT ${PUBLIC_COLUMNS},
            (SELECT d.status FROM toggle.integration_deliveries d
              WHERE d.integration_id = i.id ORDER BY d.created_at DESC, d.id DESC LIMIT 1) AS last_status
       FROM toggle.integrations i
      WHERE i.org_id = $1
      ORDER BY i.created_at ASC`,
    [orgId],
  );
}

export async function getIntegration(orgId: string, id: string): Promise<IntegrationDto> {
  const row = await maybeOne<IntegrationDto>(
    `SELECT ${PUBLIC_COLUMNS} FROM toggle.integrations WHERE org_id = $1 AND id = $2`,
    [orgId, id],
  );
  if (!row) throw notFound('Integration not found');
  return row;
}

async function loadRow(orgId: string, id: string): Promise<IntegrationRow | undefined> {
  return maybeOne<IntegrationRow>('SELECT * FROM toggle.integrations WHERE org_id = $1 AND id = $2', [orgId, id]);
}

export async function listDeliveries(orgId: string, integrationId: string, limit = DELIVERIES_SHOWN): Promise<DeliveryDto[]> {
  return query<DeliveryDto>(
    `SELECT ${DELIVERY_COLUMNS} FROM toggle.integration_deliveries
      WHERE org_id = $1 AND integration_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    [orgId, integrationId, limit],
  );
}

function normaliseEvents(events: readonly EventFilter[] | undefined): EventFilter[] {
  const list = [...new Set(events ?? ['all'])];
  if (list.length === 0) throw badRequest('Choose at least one kind of change to send.');
  if (list.includes('all')) return ['all'];
  return EVENT_GROUPS.filter((g) => list.includes(g));
}

async function assertProject(orgId: string, projectId: string | null | undefined): Promise<string | null> {
  if (!projectId) return null;
  const row = await maybeOne<{ id: string }>(
    'SELECT id FROM toggle.projects WHERE org_id = $1 AND (id = $2 OR slug = $2) AND archived_at IS NULL',
    [orgId, projectId],
  );
  if (!row) throw badRequest('That project does not exist in this workspace.');
  return row.id;
}

function newWebhookSecret(): string {
  return `whsec_${randomToken(24)}`;
}

export interface IntegrationInput {
  kind: IntegrationKind;
  url: string;
  description?: string;
  events?: EventFilter[];
  projectId?: string | null;
}

export async function createIntegration(
  auth: AuthContext,
  access: OrgAccess,
  input: IntegrationInput,
): Promise<{ integration: IntegrationDto; secret?: string }> {
  const now = Date.now();
  const id = newId('int');
  const events = normaliseEvents(input.events);
  const projectId = await assertProject(access.org.id, input.projectId);
  const description = (input.description ?? '').trim();

  let url: string;
  let targetEnc: string | null = null;
  let secretEnc: string | null = null;
  let secretPrefix: string | null = null;
  let secret: string | undefined;
  if (input.kind === 'slack') {
    const hook = assertSlackWebhookUrl(input.url);
    url = maskSlackUrl(hook);
    targetEnc = sealSecret(hook);
  } else {
    url = assertWebhookUrl(input.url);
    secret = newWebhookSecret();
    secretEnc = sealSecret(secret);
    secretPrefix = secret.slice(0, 10);
  }

  await exec(
    `INSERT INTO toggle.integrations
       (id, org_id, kind, description, url, target_enc, secret_enc, secret_prefix, events, project_id, enabled, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, true, $11, $12, $12)`,
    [id, access.org.id, input.kind, description, url, targetEnc, secretEnc, secretPrefix, jsonb(events), projectId, auth.user.id, now],
  );
  const integration = await getIntegration(access.org.id, id);

  await recordAudit({
    orgId: access.org.id,
    projectId,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'integration.created',
    resourceType: 'integration',
    resourceId: id,
    summary: `Added ${input.kind === 'slack' ? 'Slack channel' : 'webhook'} ${description ? `"${description}"` : url}`,
    after: { kind: input.kind, url, description, events, projectId },
  });

  return secret ? { integration, secret } : { integration };
}

export async function updateIntegration(
  auth: AuthContext,
  access: OrgAccess,
  id: string,
  input: { url?: string; description?: string; events?: EventFilter[]; projectId?: string | null; enabled?: boolean },
): Promise<IntegrationDto> {
  const row = await loadRow(access.org.id, id);
  if (!row) throw notFound('Integration not found');

  let url = row.url;
  let targetEnc = row.target_enc;
  if (input.url !== undefined && input.url.trim() !== '') {
    if (row.kind === 'slack') {
      const hook = assertSlackWebhookUrl(input.url);
      url = maskSlackUrl(hook);
      targetEnc = sealSecret(hook);
    } else {
      url = assertWebhookUrl(input.url);
    }
  }
  const events = input.events !== undefined ? normaliseEvents(input.events) : row.events;
  const projectId = input.projectId !== undefined ? await assertProject(access.org.id, input.projectId) : row.project_id;
  const description = input.description !== undefined ? input.description.trim() : row.description;

  let enabled = row.enabled;
  let disabledReason = row.disabled_reason;
  let disabledAt = row.disabled_at;
  let failures = row.consecutive_failures;
  const now = Date.now();
  if (input.enabled === true && !row.enabled) {
    enabled = true;
    disabledReason = null;
    disabledAt = null;
    failures = 0;
  } else if (input.enabled === false && row.enabled) {
    enabled = false;
    disabledReason = 'manual';
    disabledAt = now;
  }

  await exec(
    `UPDATE toggle.integrations
        SET url = $3, target_enc = $4, events = $5::jsonb, project_id = $6, description = $7,
            enabled = $8, disabled_reason = $9, disabled_at = $10, consecutive_failures = $11, updated_at = $12
      WHERE org_id = $1 AND id = $2`,
    [access.org.id, id, url, targetEnc, jsonb(events), projectId, description, enabled, disabledReason, disabledAt, failures, now],
  );
  const updated = await getIntegration(access.org.id, id);

  const label = row.kind === 'slack' ? 'Slack channel' : 'webhook';
  const verb = input.enabled === true && !row.enabled ? 'Enabled' : input.enabled === false && row.enabled ? 'Disabled' : 'Updated';
  await recordAudit({
    orgId: access.org.id,
    projectId: projectId,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'integration.updated',
    resourceType: 'integration',
    resourceId: id,
    summary: `${verb} ${label} ${description ? `"${description}"` : url}`,
    before: { url: row.url, description: row.description, events: row.events, projectId: row.project_id, enabled: row.enabled },
    after: { url, description, events, projectId, enabled },
  });
  return updated;
}

export async function deleteIntegration(auth: AuthContext, access: OrgAccess, id: string): Promise<void> {
  const row = await loadRow(access.org.id, id);
  if (!row) throw notFound('Integration not found');
  await exec('DELETE FROM toggle.integrations WHERE org_id = $1 AND id = $2', [access.org.id, id]);
  await recordAudit({
    orgId: access.org.id,
    projectId: row.project_id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'integration.deleted',
    resourceType: 'integration',
    resourceId: id,
    summary: `Deleted ${row.kind === 'slack' ? 'Slack channel' : 'webhook'} ${row.description ? `"${row.description}"` : row.url}`,
    before: { kind: row.kind, url: row.url, description: row.description },
  });
}

export async function rollWebhookSecret(auth: AuthContext, access: OrgAccess, id: string): Promise<{ secret: string }> {
  const row = await loadRow(access.org.id, id);
  if (!row) throw notFound('Integration not found');
  if (row.kind !== 'webhook') throw badRequest('Only webhooks have a signing secret.');
  const secret = newWebhookSecret();
  await exec(
    'UPDATE toggle.integrations SET secret_enc = $3, secret_prefix = $4, updated_at = $5 WHERE org_id = $1 AND id = $2',
    [access.org.id, id, sealSecret(secret), secret.slice(0, 10), Date.now()],
  );
  await recordAudit({
    orgId: access.org.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'integration.secret_rolled',
    resourceType: 'integration',
    resourceId: id,
    summary: `Replaced the signing secret for webhook ${row.description ? `"${row.description}"` : row.url}`,
  });
  return { secret };
}

// ---- delivery ---------------------------------------------------------------------

interface SendResult {
  ok: boolean;
  status: number | null;
  body: string | null;
  durationMs: number;
  error: string | null;
}

function bodyFor(row: IntegrationRow, ctx: EventContext): string {
  if (row.kind === 'slack') return JSON.stringify(formatSlackMessage(ctx.event, { actorName: ctx.actorName }));
  return JSON.stringify(ctx.event);
}

async function send(row: IntegrationRow, body: string, delivery: { id: string; event_type: string }): Promise<SendResult> {
  const started = Date.now();
  const fail = (error: string): SendResult => ({ ok: false, status: null, body: null, durationMs: Date.now() - started, error });

  let target: string;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT };
  try {
    if (row.kind === 'slack') {
      target = openSecret(row.target_enc ?? '');
      if (!isSlackWebhookUrl(target)) return fail('The saved Slack URL is not valid. Edit the integration and paste it again.');
    } else {
      target = row.url;
      const problem = webhookUrlProblem(target);
      if (problem) return fail(problem);
      const secret = openSecret(row.secret_enc ?? '');
      headers['X-Toggle-Signature'] = signatureHeader(secret, body);
      headers['X-Toggle-Event'] = delivery.event_type;
      headers['X-Toggle-Delivery'] = delivery.id;
    }
  } catch {
    return fail('The saved secret could not be read. Roll the secret or recreate the integration.');
  }

  try {
    const res = await fetch(target, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    const text = (await res.text().catch(() => '')).slice(0, 500);
    const durationMs = Date.now() - started;
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, body: text, durationMs, error: null };
    const error =
      res.status >= 300 && res.status < 400
        ? `Redirected with ${res.status}. Redirects are not followed; use the final URL.`
        : `The endpoint answered ${res.status}.`;
    return { ok: false, status: res.status || null, body: text, durationMs, error };
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') return fail('No answer within 5 seconds.');
    const message = err instanceof Error ? err.message : 'network error';
    return fail(`Could not connect: ${message}`.slice(0, 300));
  }
}

async function recordResult(row: IntegrationRow, delivery: DeliveryDto, result: SendResult): Promise<DeliveryDto> {
  const now = Date.now();
  const attempts = delivery.attempts + 1;
  // Test sends and manual resends are one-off: the person sees the result and can resend.
  const retry = !result.ok && !delivery.manual && attempts < MAX_ATTEMPTS && row.enabled;
  const status: DeliveryDto['status'] = result.ok ? 'succeeded' : retry ? 'retrying' : 'failed';
  const nextAttemptAt = retry ? now + RETRY_BACKOFF_MS[attempts - 1]! : null;

  const updated = await one<DeliveryDto>(
    `UPDATE toggle.integration_deliveries
        SET status = $2, attempts = $3, response_status = $4, response_body = $5, duration_ms = $6, error = $7,
            next_attempt_at = $8, updated_at = $9
      WHERE id = $1
      RETURNING ${DELIVERY_COLUMNS}`,
    [delivery.id, status, attempts, result.status, result.body, result.durationMs, result.error, nextAttemptAt, now],
  );

  if (result.ok) {
    await exec(
      `UPDATE toggle.integrations
          SET consecutive_failures = 0, last_delivery_at = $2, last_success_at = $2
        WHERE id = $1`,
      [row.id, now],
    );
  } else {
    const after = await one<{ enabled: boolean; consecutive_failures: number }>(
      `UPDATE toggle.integrations
          SET consecutive_failures = consecutive_failures + 1,
              last_delivery_at = $2,
              enabled = CASE WHEN enabled AND consecutive_failures + 1 >= $3 THEN false ELSE enabled END,
              disabled_reason = CASE WHEN enabled AND consecutive_failures + 1 >= $3 THEN 'failures' ELSE disabled_reason END,
              disabled_at = CASE WHEN enabled AND consecutive_failures + 1 >= $3 THEN $2 ELSE disabled_at END
        WHERE id = $1
        RETURNING enabled, consecutive_failures`,
      [row.id, now, AUTO_DISABLE_AFTER],
    );
    if (!after.enabled && row.enabled) {
      await exec(
        `UPDATE toggle.integration_deliveries
            SET status = 'failed', next_attempt_at = NULL, updated_at = $2,
                error = coalesce(error, '') || ' Endpoint turned off after ${AUTO_DISABLE_AFTER} failed deliveries in a row.'
          WHERE integration_id = $1 AND status = 'retrying'`,
        [row.id, now],
      );
      if (updated.status === 'retrying') {
        return one<DeliveryDto>(`SELECT ${DELIVERY_COLUMNS} FROM toggle.integration_deliveries WHERE id = $1`, [updated.id]);
      }
    }
  }
  return updated;
}

async function insertDelivery(
  row: IntegrationRow,
  input: { eventId: string; eventType: string; summary: string; body: string; manual: boolean },
): Promise<DeliveryDto> {
  const now = Date.now();
  const delivery = await one<DeliveryDto>(
    `INSERT INTO toggle.integration_deliveries
       (id, org_id, integration_id, event_id, event_type, summary, body, status, attempts, manual, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', 0, $8, $9, $9)
     RETURNING ${DELIVERY_COLUMNS}`,
    [newId('dlv'), row.org_id, row.id, input.eventId, input.eventType, input.summary.slice(0, 500), input.body, input.manual, now],
  );
  // Keep the table small: old finished deliveries are not shown anywhere.
  await exec(
    `DELETE FROM toggle.integration_deliveries
      WHERE integration_id = $1 AND status IN ('succeeded', 'failed')
        AND id IN (
          SELECT id FROM toggle.integration_deliveries WHERE integration_id = $1
          ORDER BY created_at DESC, id DESC OFFSET ${DELIVERIES_KEPT}
        )`,
    [row.id],
  );
  return delivery;
}

async function deliver(row: IntegrationRow, delivery: DeliveryDto, body: string): Promise<DeliveryDto> {
  const result = await send(row, body, delivery);
  return recordResult(row, delivery, result);
}

/** Sends one audit event to every matching enabled integration, then retries anything due. */
export async function dispatchAuditEvent(record: AuditRecordForNotify): Promise<void> {
  const rows = await query<IntegrationRow>('SELECT * FROM toggle.integrations WHERE org_id = $1 AND enabled = true', [
    record.orgId,
  ]);
  const matching = rows.filter(
    (row) =>
      matchesEventFilter(row.events, record.resourceType) && (row.project_id === null || row.project_id === record.projectId),
  );
  if (matching.length > 0) {
    const ctx = await buildEvent(record);
    await Promise.all(
      matching.map(async (row) => {
        const body = bodyFor(row, ctx);
        const delivery = await insertDelivery(row, {
          eventId: record.id,
          eventType: record.action,
          summary: record.summary,
          body,
          manual: false,
        });
        await deliver(row, delivery, body);
      }),
    );
  }
  await retryDueDeliveries(record.orgId);
}

/** Called by recordAudit: schedules delivery after the response so the request is not slowed. */
export function notifyAuditEvent(record: AuditRecordForNotify): void {
  if (record.resourceType === 'integration') return;
  runInBackground('notifications', () => dispatchAuditEvent(record));
}

/** Retries failed deliveries whose backoff has passed. Safe to run concurrently. */
export async function retryDueDeliveries(orgId: string, limit = 10): Promise<number> {
  const now = Date.now();
  const due = await query<{ id: string }>(
    `SELECT id FROM toggle.integration_deliveries
      WHERE org_id = $1 AND status = 'retrying' AND next_attempt_at <= $2
      ORDER BY next_attempt_at ASC
      LIMIT $3`,
    [orgId, now, limit],
  );
  let attempted = 0;
  for (const { id } of due) {
    // Claim it by pushing next_attempt_at forward, so a concurrent run skips it.
    const claimed = await maybeOne<DeliveryDto & { body: string }>(
      `UPDATE toggle.integration_deliveries
          SET next_attempt_at = $3
        WHERE id = $1 AND status = 'retrying' AND next_attempt_at <= $2
        RETURNING ${DELIVERY_COLUMNS}, body`,
      [id, now, now + 60_000],
    );
    if (!claimed) continue;
    const row = await loadRow(orgId, claimed.integration_id);
    if (!row?.enabled) {
      await exec(
        `UPDATE toggle.integration_deliveries
            SET status = 'failed', next_attempt_at = NULL, error = 'Not retried: the endpoint is turned off.', updated_at = $2
          WHERE id = $1`,
        [id, now],
      );
      continue;
    }
    await deliver(row, claimed, claimed.body);
    attempted++;
  }
  return attempted;
}

/** Lazily retries due deliveries in the background (dashboard visits). */
export function scheduleRetries(orgId: string): void {
  runInBackground('webhook retries', async () => {
    await retryDueDeliveries(orgId);
  });
}

export async function sendTestEvent(auth: AuthContext, access: OrgAccess, id: string): Promise<DeliveryDto> {
  const row = await loadRow(access.org.id, id);
  if (!row) throw notFound('Integration not found');
  const ctx: EventContext = {
    actorName: auth.user.name || auth.user.email.split('@')[0] || 'Someone',
    event: {
      id: newId('evt_test'),
      type: 'integration.test',
      createdAt: new Date().toISOString(),
      org: { id: access.org.id, slug: access.org.slug, name: access.org.name },
      project: null,
      actor: { email: auth.user.email },
      summary: 'Test event sent from the Toggle dashboard',
      resource: { type: 'integration', id: row.id },
    },
  };
  const body = bodyFor(row, ctx);
  const delivery = await insertDelivery(row, {
    eventId: ctx.event.id,
    eventType: ctx.event.type,
    summary: ctx.event.summary,
    body,
    manual: true,
  });
  return deliver(row, delivery, body);
}

export async function resendDelivery(access: OrgAccess, id: string, deliveryId: string): Promise<DeliveryDto> {
  const row = await loadRow(access.org.id, id);
  if (!row) throw notFound('Integration not found');
  const original = await maybeOne<DeliveryDto & { body: string }>(
    `SELECT ${DELIVERY_COLUMNS}, body FROM toggle.integration_deliveries WHERE org_id = $1 AND integration_id = $2 AND id = $3`,
    [access.org.id, id, deliveryId],
  );
  if (!original) throw notFound('Delivery not found');
  // A retry still pending for the original would deliver the event twice.
  if (original.status === 'retrying') {
    await exec(
      `UPDATE toggle.integration_deliveries SET status = 'failed', next_attempt_at = NULL, updated_at = $2 WHERE id = $1`,
      [original.id, Date.now()],
    );
  }
  const delivery = await insertDelivery(row, {
    eventId: original.event_id,
    eventType: original.event_type,
    summary: original.summary,
    body: original.body,
    manual: true,
  });
  return deliver(row, delivery, original.body);
}
