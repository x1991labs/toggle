import { maybeOne, query } from '@/server/db.ts';
import { config } from '@/server/env.ts';
import { route } from '@/server/http.ts';

export const GET = route(
  async () => {
    await query('SELECT 1 AS ok');
    const schemaRow = await maybeOne<{ ok: boolean }>(`SELECT to_regclass('toggle.flags') IS NOT NULL AS ok`);
    const authConfigured = Boolean(process.env.CLERK_SECRET_KEY?.trim());
    return {
      ok: true,
      product: 'toggle',
      schemaReady: Boolean(schemaRow?.ok),
      authConfigured,
      billingProvider: config.billingProvider,
      gates: config.gates,
    };
  },
  { csrf: false },
);
