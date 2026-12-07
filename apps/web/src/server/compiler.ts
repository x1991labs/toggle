import {
  computeRulesetEtag,
  filterRulesetForClient,
  formatSignatureHeader,
  parseSignatureHeader,
  signRulesetEd25519,
  type CompiledFlag,
  type CompiledSegment,
  type FlagValueType,
  type Prerequisite,
  type RulesetV1,
  type ServeSpec,
  type TargetingRule,
  type Variation,
} from '@x1991/toggle-engine';
import { getRulesetStore, type CachedRulesetRecord } from './adapters/ruleset-store/index.ts';
import { maybeOne, one, tx } from './db.ts';
import { getEnvironmentSigner, type EnvironmentSigner } from './signing-keys.ts';

/**
 * A delivered ruleset record. `signature` is the full `X-Toggle-Signature` value
 * (`ed25519=<base64url>`) and `keyId` names the environment key that made it.
 */
export interface SignedRulesetRecord extends CachedRulesetRecord {
  keyId: string;
}

async function signFor(signer: EnvironmentSigner, ruleset: RulesetV1): Promise<string> {
  return formatSignatureHeader(await signRulesetEd25519(ruleset, signer.privateKey));
}

/** Records written before Ed25519 signing (HMAC hex, no key id) are rebuilt, never served. */
function isCurrentRecord(record: CachedRulesetRecord): record is SignedRulesetRecord {
  const keyId = (record as Partial<SignedRulesetRecord>).keyId;
  return typeof keyId === 'string' && keyId.length > 0 && parseSignatureHeader(record.signature) !== null;
}

interface CompileEnvRow {
  id: string;
  org_id: string;
  project_id: string;
  project_slug: string;
  key: string;
  ruleset_version: number;
}

interface FlagWithConfigRow {
  key: string;
  value_type: FlagValueType;
  variations: Variation[];
  client_side_available: boolean;
  enabled: boolean;
  off_variation: string;
  default_serve: ServeSpec;
  targets: Record<string, string[]>;
  rules: TargetingRule[];
  prerequisites: Prerequisite[];
  salt: string;
  version: number;
}

interface SegmentRow {
  key: string;
  included_keys: string[];
  excluded_keys: string[];
  rules: CompiledSegment['rules'];
  version: number;
}

/**
 * Compiles all active flags & segments for an environment into a `toggle.ruleset/v1`
 * signed with the environment's Ed25519 key (created on first compile),
 * bumps `ruleset_version`, stores an immutable snapshot in `toggle.ruleset_snapshots`,
 * and publishes both `server` and `client` (filtered) projections to the edge RulesetStore.
 */
export async function compileAndPublishEnvironment(environmentId: string): Promise<{
  ruleset: RulesetV1;
  etag: string;
  signature: string;
  keyId: string;
}> {
  const now = Date.now();

  const { ruleset, orgId, envId } = await tx(async (q) => {
    const envRows = await q.query<CompileEnvRow>(
      `SELECT e.id, e.org_id, e.project_id, p.slug AS project_slug, e.key, e.ruleset_version
         FROM toggle.environments e
         JOIN toggle.projects p ON p.id = e.project_id
        WHERE e.id = $1
        FOR UPDATE`,
      [environmentId],
    );
    const env = envRows[0];
    if (!env) throw new Error(`Environment ${environmentId} not found`);

    const nextVersion = env.ruleset_version + 1;
    await q.exec(
      `UPDATE toggle.environments SET ruleset_version = $2, updated_at = $3 WHERE id = $1`,
      [environmentId, nextVersion, now],
    );

    const flagRows = await q.query<FlagWithConfigRow>(
      `SELECT f.key, f.value_type, f.variations, f.client_side_available,
              fc.enabled, fc.off_variation, fc.default_serve, fc.targets, fc.rules, fc.prerequisites, fc.salt, fc.version
         FROM toggle.flags f
         JOIN toggle.flag_configs fc ON fc.flag_id = f.id AND fc.environment_id = $1
        WHERE f.project_id = $2 AND f.archived_at IS NULL
        ORDER BY f.key ASC`,
      [environmentId, env.project_id],
    );

    const segmentRows = await q.query<SegmentRow>(
      `SELECT key, included_keys, excluded_keys, rules, version
         FROM toggle.segments
        WHERE environment_id = $1
        ORDER BY key ASC`,
      [environmentId],
    );

    const flags: Record<string, CompiledFlag> = {};
    for (const row of flagRows) {
      flags[row.key] = {
        key: row.key,
        valueType: row.value_type,
        enabled: row.enabled,
        offVariation: row.off_variation,
        defaultServe: row.default_serve,
        variations: row.variations,
        targets: row.targets ?? {},
        rules: row.rules ?? [],
        prerequisites: row.prerequisites ?? [],
        salt: row.salt,
        version: row.version,
        clientSideAvailable: row.client_side_available,
      };
    }

    const segments: Record<string, CompiledSegment> = {};
    for (const row of segmentRows) {
      segments[row.key] = {
        key: row.key,
        includedKeys: row.included_keys ?? [],
        excludedKeys: row.excluded_keys ?? [],
        rules: row.rules ?? [],
        version: row.version,
      };
    }

    const compiled: RulesetV1 = {
      schema: 'toggle.ruleset/v1',
      projectKey: env.project_slug,
      environmentKey: env.key,
      version: nextVersion,
      generatedAt: new Date(now).toISOString(),
      flags,
      segments,
    };

    return { ruleset: compiled, orgId: env.org_id, envId: env.id };
  });

  const signer = await getEnvironmentSigner(envId);
  const payloadJson = JSON.stringify(ruleset);
  const etag = await computeRulesetEtag(ruleset);
  const signature = await signFor(signer, ruleset);

  await one(
    `INSERT INTO toggle.ruleset_snapshots (environment_id, org_id, version, etag, payload_json, signature, signing_key_id, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (environment_id, version) DO UPDATE SET etag = EXCLUDED.etag, payload_json = EXCLUDED.payload_json,
       signature = EXCLUDED.signature, signing_key_id = EXCLUDED.signing_key_id
     RETURNING version`,
    [envId, orgId, ruleset.version, etag, payloadJson, signature, signer.keyId, now],
  );

  // Build and store the filtered client projection
  const clientRuleset = filterRulesetForClient(ruleset);
  const clientPayloadJson = JSON.stringify(clientRuleset);
  const clientEtag = await computeRulesetEtag(clientRuleset);
  const clientSignature = await signFor(signer, clientRuleset);

  const store = getRulesetStore();
  const serverRecord: SignedRulesetRecord = {
    version: ruleset.version,
    etag,
    signature,
    keyId: signer.keyId,
    payloadJson,
    publishedAt: now,
  };
  const clientRecord: SignedRulesetRecord = {
    version: clientRuleset.version,
    etag: clientEtag,
    signature: clientSignature,
    keyId: signer.keyId,
    payloadJson: clientPayloadJson,
    publishedAt: now,
  };
  await Promise.all([store.put(envId, 'server', serverRecord), store.put(envId, 'client', clientRecord)]);

  return { ruleset, etag, signature, keyId: signer.keyId };
}

/**
 * Loads the latest ruleset for SDK delivery (edge cache first, falling back to DB snapshot or on-demand compile).
 */
export async function getPublishedRuleset(
  environmentId: string,
  kind: 'server' | 'client',
): Promise<SignedRulesetRecord & { ruleset: RulesetV1 }> {
  const store = getRulesetStore();
  const cached = await store.get(environmentId, kind);
  if (cached && isCurrentRecord(cached)) {
    return { ...cached, ruleset: JSON.parse(cached.payloadJson) as RulesetV1 };
  }

  const latest = await maybeOne<{
    version: number;
    etag: string;
    payload_json: string;
    published_at: number;
  }>(
    `SELECT version, etag, payload_json, published_at
       FROM toggle.ruleset_snapshots
      WHERE environment_id = $1
      ORDER BY version DESC
      LIMIT 1`,
    [environmentId],
  );

  if (!latest) {
    await compileAndPublishEnvironment(environmentId);
    const fresh = await store.get(environmentId, kind);
    if (!fresh || !isCurrentRecord(fresh)) throw new Error('Failed to compile environment ruleset');
    return { ...fresh, ruleset: JSON.parse(fresh.payloadJson) as RulesetV1 };
  }

  // Re-sign with the environment's current key: the snapshot may predate it
  // (HMAC-era snapshots, or a rotation), and signing is cheap.
  const signer = await getEnvironmentSigner(environmentId);
  const serverRuleset = JSON.parse(latest.payload_json) as RulesetV1;
  if (kind === 'server') {
    const rec: SignedRulesetRecord = {
      version: latest.version,
      etag: latest.etag,
      signature: await signFor(signer, serverRuleset),
      keyId: signer.keyId,
      payloadJson: latest.payload_json,
      publishedAt: latest.published_at,
    };
    await store.put(environmentId, 'server', rec);
    return { ...rec, ruleset: serverRuleset };
  }

  const clientRuleset = filterRulesetForClient(serverRuleset);
  const clientPayloadJson = JSON.stringify(clientRuleset);
  const rec: SignedRulesetRecord = {
    version: clientRuleset.version,
    etag: await computeRulesetEtag(clientRuleset),
    signature: await signFor(signer, clientRuleset),
    keyId: signer.keyId,
    payloadJson: clientPayloadJson,
    publishedAt: latest.published_at,
  };
  await store.put(environmentId, 'client', rec);
  return { ...rec, ruleset: clientRuleset };
}
