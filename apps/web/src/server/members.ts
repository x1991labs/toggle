import type { AuthContext, OrgAccess } from './access.ts';
import { effectiveRole } from './access.ts';
import { recordAudit } from './audit.ts';
import { exec, maybeOne, query } from './db.ts';
import { requireCapability, type Role } from './entitlements.ts';
import { badRequest, notFound } from './errors.ts';

export async function listMembers(orgId: string) {
  const rows = await query<{
    user_id: string;
    email: string;
    name: string;
    provider_role: string;
    override_role: string | null;
    updated_at: number;
  }>(
    `SELECT m.user_id, u.email, u.name, m.role AS provider_role, tr.role AS override_role, m.updated_at
       FROM x1991.memberships m
       JOIN x1991.users u ON u.id = m.user_id
       LEFT JOIN toggle.member_roles tr ON tr.org_id = m.org_id AND tr.user_id = m.user_id
      WHERE m.org_id = $1
      ORDER BY m.created_at ASC`,
    [orgId],
  );
  return rows.map((r) => ({
    userId: r.user_id,
    email: r.email,
    name: r.name,
    providerRole: r.provider_role,
    overrideRole: r.override_role,
    effectiveRole: effectiveRole(r.provider_role, r.override_role),
  }));
}

export async function updateMemberRole(
  auth: AuthContext,
  access: OrgAccess,
  targetUserId: string,
  role: Role | null,
) {
  requireCapability(access.org.plan, 'custom_roles', 'Custom member role overrides require the Team plan');
  if (targetUserId === auth.user.id && role !== null && role !== 'admin') {
    throw badRequest('You cannot demote yourself');
  }
  const member = await maybeOne<{ user_id: string }>(
    'SELECT user_id FROM x1991.memberships WHERE org_id = $1 AND user_id = $2',
    [access.org.id, targetUserId],
  );
  if (!member) throw notFound('Member not found');

  if (role === null) {
    await exec('DELETE FROM toggle.member_roles WHERE org_id = $1 AND user_id = $2', [access.org.id, targetUserId]);
  } else {
    await exec(
      `INSERT INTO toggle.member_roles (org_id, user_id, role, updated_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = EXCLUDED.updated_at`,
      [access.org.id, targetUserId, role, Date.now()],
    );
  }

  await recordAudit({
    orgId: access.org.id,
    actorId: auth.user.id,
    actorEmail: auth.user.email,
    action: 'member.role_updated',
    resourceType: 'member',
    resourceId: targetUserId,
    summary: role ? `Set Toggle role override for ${targetUserId} to ${role}` : `Cleared Toggle role override for ${targetUserId}`,
    after: { targetUserId, role },
  });
}
