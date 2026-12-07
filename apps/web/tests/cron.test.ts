import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as cronRoute } from '../src/app/api/internal/cron/route.ts';
import { POST as createIntegrationRoute } from '../src/app/api/orgs/[org]/integrations/route.ts';
import { POST as createFlagRoute } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { GET as listProjectsRoute } from '../src/app/api/orgs/[org]/projects/route.ts';
import { drainBackgroundWork } from '../src/server/background.ts';
import { closeDb, exec, query } from '../src/server/db.ts';
import { internalToken } from '../src/server/queue-protocol.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

const origin = 'http://localhost';
const admin = () => cookieForIdentity('admin');
let status = 503;
let sent = 0;

beforeEach(async () => {
  await drainBackgroundWork();
  await resetDatabase();
  status = 503;
  sent = 0;
  vi.stubGlobal('fetch', async () => {
    sent++;
    return new Response('x', { status });
  });
  await listProjectsRoute(authedRequest(`${origin}/api/orgs/acme/projects`, admin()), ctx({ org: 'acme' }));
});

afterEach(async () => {
  await drainBackgroundWork();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await closeDb();
});

function runCron(token: string | null) {
  return cronRoute(
    new Request(`${origin}/api/internal/cron`, {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    }),
    ctx({}),
  );
}

describe('internal cron', () => {
  it('needs the internal token', async () => {
    expect((await runCron(null)).status).toBe(401);
    expect((await runCron('wrong')).status).toBe(401);
  });

  it('retries due webhook deliveries in quiet workspaces', async () => {
    const created = await createIntegrationRoute(
      authedRequest(`${origin}/api/orgs/acme/integrations`, admin(), {
        method: 'POST',
        body: JSON.stringify({ kind: 'webhook', url: 'https://hooks.example.com/cron' }),
      }),
      ctx({ org: 'acme' }),
    );
    expect(created.ok).toBe(true);
    await createFlagRoute(
      authedRequest(`${origin}/api/orgs/acme/projects/default/flags`, admin(), {
        method: 'POST',
        body: JSON.stringify({ key: 'cron-flag', name: 'Cron flag', valueType: 'boolean' }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    await drainBackgroundWork();
    const [before] = await query<{ id: string; attempts: number; status: string }>(
      'SELECT id, attempts, status FROM toggle.integration_deliveries',
    );
    expect(before).toMatchObject({ attempts: 1, status: 'retrying' });

    // Not due yet: the cron run leaves it alone.
    sent = 0;
    let res = await runCron(internalToken());
    expect(res.status).toBe(200);
    expect(((await res.json()) as { webhookRetries: number }).webhookRetries).toBe(0);
    expect(sent).toBe(0);

    // Due: the cron run sends it, with no new activity in the workspace.
    status = 200;
    await exec('UPDATE toggle.integration_deliveries SET next_attempt_at = $2 WHERE id = $1', [before!.id, Date.now() - 1]);
    res = await runCron(internalToken());
    expect(((await res.json()) as { webhookRetries: number }).webhookRetries).toBe(1);
    const [after] = await query<{ attempts: number; status: string }>(
      'SELECT attempts, status FROM toggle.integration_deliveries WHERE id = $1',
      [before!.id],
    );
    expect(after).toMatchObject({ attempts: 2, status: 'succeeded' });
  });
});
