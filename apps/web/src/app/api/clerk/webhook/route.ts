import { exec } from '@/server/db.ts';
import { config } from '@/server/env.ts';
import { badRequest, unauthorized } from '@/server/errors.ts';
import { readBody, route } from '@/server/http.ts';
import { verifySvixSignature } from '@/server/svix.ts';

export const POST = route(
  async (req) => {
    const secret = config.clerkWebhookSecret;
    if (!secret) throw unauthorized('Clerk webhook secret is not configured');

    const rawBody = await readBody(req, 512 * 1024);
    verifySvixSignature(
      rawBody,
      {
        id: req.headers.get('svix-id'),
        timestamp: req.headers.get('svix-timestamp'),
        signature: req.headers.get('svix-signature'),
      },
      secret,
    );

    let payload: { type?: string; data?: Record<string, unknown> };
    try {
      payload = JSON.parse(rawBody.toString('utf8')) as { type?: string; data?: Record<string, unknown> };
    } catch {
      throw badRequest('Invalid JSON body');
    }

    const now = Date.now();
    if (payload.type === 'organization.updated' && typeof payload.data?.id === 'string') {
      await exec('UPDATE x1991.organizations SET name = coalesce($2, name), slug = coalesce($3, slug), updated_at = $4 WHERE id = $1', [
        payload.data.id,
        typeof payload.data.name === 'string' ? payload.data.name : null,
        typeof payload.data.slug === 'string' ? payload.data.slug : null,
        now,
      ]);
    } else if (payload.type === 'organization.deleted' && typeof payload.data?.id === 'string') {
      await exec('UPDATE x1991.organizations SET deleted_at = $2, updated_at = $2 WHERE id = $1', [payload.data.id, now]);
    } else if (payload.type === 'organizationMembership.deleted' || payload.type === 'organizationMembership.updated') {
      const data = payload.data as {
        role?: unknown;
        organization?: { id?: unknown };
        public_user_data?: { user_id?: unknown };
      };
      const orgId = data.organization?.id;
      const userId = data.public_user_data?.user_id;
      if (typeof orgId === 'string' && typeof userId === 'string') {
        if (payload.type === 'organizationMembership.deleted') {
          await exec('DELETE FROM x1991.memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
        } else if (typeof data.role === 'string') {
          await exec('UPDATE x1991.memberships SET role = $3, updated_at = $4 WHERE org_id = $1 AND user_id = $2', [
            orgId,
            userId,
            data.role,
            now,
          ]);
        }
      }
    }
    return { received: true };
  },
  { csrf: false },
);
