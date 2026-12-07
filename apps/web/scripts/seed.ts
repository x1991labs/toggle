import { DEV_IDENTITIES } from '../src/server/adapters/identity/local.ts';
import { authFromSession } from '../src/server/access.ts';
import { closeDb, exec } from '../src/server/db.ts';
import { createFlag, updateFlagEnvironmentConfig } from '../src/server/flags.ts';
import { listEnvironments } from '../src/server/environments.ts';
import { listProjects } from '../src/server/projects.ts';
import { createSegment } from '../src/server/segments.ts';

async function main() {
  for (const identity of DEV_IDENTITIES) {
    const auth = await authFromSession(
      {
        userId: identity.user.id,
        org: { id: identity.org.id, slug: identity.org.slug, role: identity.role },
        loadUser: async () => ({ email: identity.user.email, name: identity.user.name }),
        loadOrg: async () => ({ name: identity.org.name, slug: identity.org.slug }),
      },
      'local',
    );
    if (identity.toggle_role) {
      await exec(
        `INSERT INTO toggle.member_roles (org_id, user_id, role, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role, updated_at = EXCLUDED.updated_at`,
        [identity.org.id, identity.user.id, identity.toggle_role, Date.now()],
      );
    }

    if (identity.key === 'admin') {
      const projects = await listProjects(identity.org.id);
      const project = projects[0]!;
      const envs = await listEnvironments(project.id, identity.org.id);
      const prod = envs.find((e) => e.key === 'production')!;

      // Add a realistic segment and progressive rollout flag for local demoing
      try {
        await createSegment(
          auth,
          { org: auth.org!, role: 'admin', project: project as never, environment: prod as never },
          {
            key: 'beta-testers',
            name: 'Beta Testers',
            description: 'Internal staff and early-access workspaces',
            includedKeys: ['user_ada_1'],
            rules: [{ id: 'seg-staff', clauses: [{ attribute: 'email', operator: 'ends_with', values: ['@acme.example'] }] }],
          },
        );
      } catch {
        /* already seeded */
      }

      try {
        const created = await createFlag(
          auth,
          { org: auth.org!, role: 'admin', project: project as never },
          {
            key: 'checkout-v2',
            name: 'Checkout v2',
            description: 'Progressive rollout of the redesigned checkout flow',
            valueType: 'boolean',
            clientSideAvailable: true,
            tags: ['checkout', 'release'],
          },
        );
        await updateFlagEnvironmentConfig(
          auth,
          { org: auth.org!, role: 'admin', project: project as never, flag: created.flag as never },
          { org: auth.org!, role: 'admin', project: project as never, environment: prod as never },
          {
            enabled: true,
            defaultServe: {
              kind: 'rollout',
              weights: [
                { variation: 'on', weight: 25_000 },
                { variation: 'off', weight: 75_000 },
              ],
            },
            rules: [
              {
                id: 'r-beta',
                description: 'Enable for beta-testers segment',
                clauses: [{ attribute: '', operator: 'segment_match', values: ['beta-testers'] }],
                serve: { kind: 'variation', variation: 'on' },
              },
            ],
          },
        );
      } catch {
        /* already seeded */
      }
    }
  }

  console.log('[toggle] seed complete');
  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
