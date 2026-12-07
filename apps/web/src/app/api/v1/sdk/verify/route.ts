import { getEnvironmentSigningKey } from '@/server/signing-keys.ts';
import { authenticateSdkRequest, corsPreflight, getPublishedRuleset, route } from '../shared.ts';

/**
 * Zero-PII verification endpoint for SDKs and AI coding agents:
 * checks that the key is valid and active, then lists visible flags for that key kind,
 * and returns the environment's public key for verifying ruleset signatures.
 */
export const GET = route(
  async (req) => {
    const sdk = await authenticateSdkRequest(req);
    const snapshot = await getPublishedRuleset(sdk.environmentId, sdk.kind);
    const signing = await getEnvironmentSigningKey(sdk.environmentId);
    const flags = Object.values(snapshot.ruleset.flags).map((f) => ({
      key: f.key,
      valueType: f.valueType,
      enabled: f.enabled,
      clientSideAvailable: f.clientSideAvailable,
      version: f.version,
    }));

    return {
      ok: true,
      projectKey: snapshot.ruleset.projectKey,
      environmentKey: snapshot.ruleset.environmentKey,
      keyKind: sdk.kind,
      rulesetVersion: snapshot.version,
      etag: snapshot.etag,
      signatureAlgorithm: 'ed25519',
      signingPublicKey: signing.publicKey,
      signingKeyId: signing.keyId,
      flagCount: flags.length,
      flags,
    };
  },
  { csrf: false, cors: true },
);

export const OPTIONS = corsPreflight;
