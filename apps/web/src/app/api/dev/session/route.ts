import { z } from 'zod';
import { authFromSession } from '@/server/access.ts';
import {
  DEV_IDENTITIES,
  devSessionCookie,
  sessionFromDevData,
  signDevSession,
  type DevSessionData,
} from '@/server/adapters/identity/local.ts';
import { exec } from '@/server/db.ts';
import { config } from '@/server/env.ts';
import { badRequest, forbidden } from '@/server/errors.ts';
import { json, parse, readJson, route } from '@/server/http.ts';

const schema = z.object({ key: z.string().min(1) });

export const POST = route(async (req) => {
  if (config.isStrictProduction || config.authMode !== 'local') {
    throw forbidden('Local development sign-in is disabled');
  }
  const { key } = parse(schema, await readJson(req));
  const identity = DEV_IDENTITIES.find((i) => i.key === key);
  if (!identity) throw badRequest('Unknown development identity');

  const data: DevSessionData = {
    user: identity.user,
    org: identity.org,
    role: identity.role,
    iat: Date.now(),
  };

  await authFromSession(sessionFromDevData(data), 'local');
  if (identity.toggle_role) {
    await exec(
      `INSERT INTO toggle.member_roles (org_id, user_id, role, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = EXCLUDED.updated_at`,
      [identity.org.id, identity.user.id, identity.toggle_role, Date.now()],
    );
  }

  const secure = new URL(req.url).protocol === 'https:';
  return json(
    { ok: true, user: identity.user, org: identity.org },
    200,
    { 'Set-Cookie': devSessionCookie(signDevSession(data), secure) },
  );
});

export const DELETE = route(async (req) => {
  const secure = new URL(req.url).protocol === 'https:';
  return json({ ok: true }, 200, { 'Set-Cookie': devSessionCookie(null, secure) });
});
