import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  canonicalJson,
  computeRulesetEtag,
  parseSignatureHeader,
  signingKeyId,
  verifyRulesetEd25519,
  type RulesetV1,
} from '@x1991/toggle-engine';
import { createToggleClient } from '@x1991/toggle-sdk';
import { POST as createKey } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/keys/route.ts';
import { DELETE as revokeSpecificKey } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/keys/[keyId]/route.ts';
import { POST as createSegment } from '../src/app/api/orgs/[org]/projects/[project]/environments/[env]/segments/route.ts';
import { POST as createFlag } from '../src/app/api/orgs/[org]/projects/[project]/flags/route.ts';
import { PUT as putFlagEnv } from '../src/app/api/orgs/[org]/projects/[project]/flags/[flag]/environments/[env]/route.ts';
import { GET as getUsage } from '../src/app/api/orgs/[org]/usage/route.ts';
import { POST as sdkEvaluate } from '../src/app/api/v1/sdk/evaluate/route.ts';
import { GET as sdkRuleset } from '../src/app/api/v1/sdk/ruleset/route.ts';
import { GET as sdkStream } from '../src/app/api/v1/sdk/stream/route.ts';
import { POST as sdkTelemetry } from '../src/app/api/v1/sdk/telemetry/route.ts';
import { GET as sdkVerify } from '../src/app/api/v1/sdk/verify/route.ts';
import { getRulesetStore } from '../src/server/adapters/ruleset-store/index.ts';
import { compileAndPublishEnvironment } from '../src/server/compiler.ts';
import { closeDb, maybeOne, one } from '../src/server/db.ts';
import {
  getEnvironmentSigner,
  openPrivateKey,
  rotateEnvironmentSigningKey,
  SigningKeyUnavailableError,
} from '../src/server/signing-keys.ts';
import { authedRequest, cookieForIdentity, ctx, resetDatabase } from './helpers.ts';

describe('SDK delivery, client isolation, signature, ETag 304, telemetry & parity', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await closeDb();
  });

  it('filters server-only flags and unreferenced segments from client keys and matches SDK vs REST evaluation', async () => {
    const adminCookie = cookieForIdentity('admin');

    // Trigger starter workspace + create a server-only segment and a server-only flag
    const segRes = await createSegment(
      authedRequest('http://localhost/api/orgs/acme/projects/default/environments/development/segments', adminCookie, {
        method: 'POST',
        body: JSON.stringify({
          key: 'internal-ops',
          name: 'Internal Ops',
          includedKeys: ['user_ops_1'],
        }),
      }),
      ctx({ org: 'acme', project: 'default', env: 'development' }),
    );
    expect(segRes.status).toBe(200);

    const flagRes = await createFlag(
      authedRequest('http://localhost/api/orgs/acme/projects/default/flags', adminCookie, {
        method: 'POST',
        body: JSON.stringify({
          key: 'backend-limit',
          name: 'Backend limit',
          valueType: 'number',
          clientSideAvailable: false,
        }),
      }),
      ctx({ org: 'acme', project: 'default' }),
    );
    expect(flagRes.status).toBe(201);

    await putFlagEnv(
      authedRequest(
        'http://localhost/api/orgs/acme/projects/default/flags/backend-limit/environments/development',
        adminCookie,
        {
          method: 'PUT',
          body: JSON.stringify({
            enabled: true,
            rules: [
              {
                id: 'r-ops',
                clauses: [{ attribute: '', operator: 'segment_match', values: ['internal-ops'] }],
                serve: { kind: 'variation', variation: 'high' },
              },
            ],
            defaultServe: { kind: 'variation', variation: 'low' },
          }),
        },
      ),
      ctx({ org: 'acme', project: 'default', flag: 'backend-limit', env: 'development' }),
    );

    // Mint both a server key and a client key
    const srvRes = await createKey(
      authedRequest('http://localhost/api/orgs/acme/projects/default/environments/development/keys', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ kind: 'server', label: 'Test Server' }),
      }),
      ctx({ org: 'acme', project: 'default', env: 'development' }),
    );
    const { secret: srvSecret, key: srvKeyMeta } = (await srvRes.json()) as { secret: string; key: { id: string } };

    const cliRes = await createKey(
      authedRequest('http://localhost/api/orgs/acme/projects/default/environments/development/keys', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ kind: 'client', label: 'Test Client' }),
      }),
      ctx({ org: 'acme', project: 'default', env: 'development' }),
    );
    const { secret: cliSecret } = (await cliRes.json()) as { secret: string };

    // Client key must NOT receive backend-limit or internal-ops segment
    const cliVerify = await sdkVerify(
      new Request('http://localhost/api/v1/sdk/verify', {
        headers: { authorization: `Bearer ${cliSecret}` },
      }),
      ctx({}),
    );
    expect(cliVerify.status).toBe(200);
    const cliVerifyJson = (await cliVerify.json()) as {
      ok: boolean;
      keyKind: string;
      flags: Array<{ key: string }>;
    };
    expect(cliVerifyJson.ok).toBe(true);
    expect(cliVerifyJson.keyKind).toBe('client');
    expect(cliVerifyJson.flags.map((f) => f.key)).toEqual(['new-onboarding']);

    const cliFetch = await sdkRuleset(
      new Request('http://localhost/api/v1/sdk/ruleset', {
        headers: { authorization: `Bearer ${cliSecret}` },
      }),
      ctx({}),
    );
    expect(cliFetch.status).toBe(200);
    const cliRuleset = (await cliFetch.json()) as RulesetV1;
    expect(cliRuleset.flags['new-onboarding']).toBeDefined();
    expect(cliRuleset.flags['backend-limit']).toBeUndefined();
    expect(cliRuleset.segments['internal-ops']).toBeUndefined();

    // Server key receives full ruleset with a valid Ed25519 signature and ETag 304 support
    const srvFetch = await sdkRuleset(
      new Request('http://localhost/api/v1/sdk/ruleset', {
        headers: { authorization: `Bearer ${srvSecret}` },
      }),
      ctx({}),
    );
    expect(srvFetch.status).toBe(200);
    const etag = srvFetch.headers.get('etag')!;
    const sig = srvFetch.headers.get('x-toggle-signature')!;
    const keyId = srvFetch.headers.get('x-toggle-key-id')!;
    const srvRuleset = (await srvFetch.json()) as RulesetV1;
    expect(srvRuleset.flags['backend-limit']).toBeDefined();
    expect(srvRuleset.segments['internal-ops']).toBeDefined();
    expect(sig).toMatch(/^ed25519=[A-Za-z0-9_-]{86}$/);
    // Customers verify with the public key from /api/v1/sdk/verify: no shared secret.
    const { signingPublicKey, signingKeyId: verifyKeyId } = cliVerifyJson as unknown as {
      signingPublicKey: string;
      signingKeyId: string;
    };
    expect(keyId).toBe(verifyKeyId);
    expect(await signingKeyId(signingPublicKey)).toBe(keyId);
    expect(await verifyRulesetEd25519(srvRuleset, sig, signingPublicKey)).toBe(true);
    expect(await verifyRulesetEd25519(cliRuleset, cliFetch.headers.get('x-toggle-signature')!, signingPublicKey)).toBe(
      true,
    );

    const notModified = await sdkRuleset(
      new Request('http://localhost/api/v1/sdk/ruleset', {
        headers: { authorization: `Bearer ${srvSecret}`, 'if-none-match': etag },
      }),
      ctx({}),
    );
    expect(notModified.status).toBe(304);

    // Wire real @x1991/toggle-sdk through route handlers and compare against POST /api/v1/sdk/evaluate
    const client = createToggleClient({
      sdkKey: srvSecret,
      baseUrl: 'http://localhost',
      signingPublicKey,
      refreshIntervalMs: 0,
      telemetryFlushIntervalMs: 0,
      fetch: async (input, init) => {
        const u = new URL(String(input));
        const req = new Request(u.toString(), init);
        if (u.pathname === '/api/v1/sdk/ruleset') return sdkRuleset(req, ctx({}));
        if (u.pathname === '/api/v1/sdk/telemetry') return sdkTelemetry(req, ctx({}));
        return new Response(null, { status: 404 });
      },
    });
    await client.ready();

    const localDetail = client.evaluate('backend-limit', 0, { key: 'user_ops_1' });
    const restRes = await sdkEvaluate(
      new Request('http://localhost/api/v1/sdk/evaluate', {
        method: 'POST',
        headers: { authorization: `Bearer ${srvSecret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ flagKey: 'backend-limit', defaultValue: 0, context: { key: 'user_ops_1' } }),
      }),
      ctx({}),
    );
    const restJson = (await restRes.json()) as { result: typeof localDetail };
    expect(localDetail.value).toBe(10);
    expect(localDetail.reason).toBe('RULE_MATCH');
    expect(restJson.result).toEqual(localDetail);

    await client.close();

    // Reject telemetry with PII / extra fields
    const badTelemetry = await sdkTelemetry(
      new Request('http://localhost/api/v1/sdk/telemetry', {
        method: 'POST',
        headers: { authorization: `Bearer ${srvSecret}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          environmentKey: 'development',
          rulesetVersion: 1,
          counts: [{ flagKey: 'backend-limit', variationKey: 'high', count: 1 }],
          userEmail: 'leak@example.com',
        }),
      }),
      ctx({}),
    );
    expect(badTelemetry.status).toBe(400);

    // Usage rollup reflects the SDK + REST evaluations (2 total)
    const usageRes = await getUsage(authedRequest('http://localhost/api/orgs/acme/usage', adminCookie), ctx({ org: 'acme' }));
    const usage = (await usageRes.json()) as { evaluations: number };
    expect(usage.evaluations).toBe(2);

    // Revoked key fails immediately with 401
    await revokeSpecificKey(
      authedRequest(
        `http://localhost/api/orgs/acme/projects/default/environments/development/keys/${srvKeyMeta.id}`,
        adminCookie,
        { method: 'DELETE' },
      ),
      ctx({ org: 'acme', project: 'default', env: 'development', keyId: srvKeyMeta.id }),
    );
    const revokedFetch = await sdkRuleset(
      new Request('http://localhost/api/v1/sdk/ruleset', {
        headers: { authorization: `Bearer ${srvSecret}` },
      }),
      ctx({}),
    );
    expect(revokedFetch.status).toBe(401);
  });

  it('creates one key per environment lazily, keeps the private key sealed, signs streams and rotates', async () => {
    const adminCookie = cookieForIdentity('admin');
    const keyRes = await createKey(
      authedRequest('http://localhost/api/orgs/acme/projects/default/environments/development/keys', adminCookie, {
        method: 'POST',
        body: JSON.stringify({ kind: 'server', label: 'Signing test' }),
      }),
      ctx({ org: 'acme', project: 'default', env: 'development' }),
    );
    const { secret } = (await keyRes.json()) as { secret: string };
    const auth = { authorization: `Bearer ${secret}` };

    const envs = await one<{ dev: string; prod: string }>(
      `SELECT max(id) FILTER (WHERE key = 'development') AS dev, max(id) FILTER (WHERE key = 'production') AS prod
         FROM toggle.environments`,
    );

    const verify = async () =>
      (await (await sdkVerify(new Request('http://localhost/api/v1/sdk/verify', { headers: auth }), ctx({}))).json()) as {
        signingPublicKey: string;
        signingKeyId: string;
        signatureAlgorithm: string;
      };
    const first = await verify();
    expect(first.signatureAlgorithm).toBe('ed25519');

    // Stored per environment: public key plain (exactly this column name), private key sealed.
    const row = await one<{
      signing_public_key: string;
      signing_key_id: string;
      signing_private_key_enc: string;
      signing_key_created_at: string;
    }>(`SELECT signing_public_key, signing_key_id, signing_private_key_enc, signing_key_created_at FROM toggle.environments WHERE id = $1`, [
      envs.dev,
    ]);
    expect(row.signing_public_key).toBe(first.signingPublicKey);
    expect(row.signing_key_id).toBe(first.signingKeyId);
    expect(row.signing_private_key_enc).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const plainPrivate = await openPrivateKey(envs.dev, row.signing_private_key_enc);
    expect(row.signing_private_key_enc).not.toContain(plainPrivate);
    // Sealed to its environment: it cannot be opened as another environment's key.
    await expect(openPrivateKey(envs.prod, row.signing_private_key_enc)).rejects.toBeInstanceOf(SigningKeyUnavailableError);

    // Another environment gets its own key; concurrent first uses agree on one key.
    const [a, b] = await Promise.all([getEnvironmentSigner(envs.prod), getEnvironmentSigner(envs.prod)]);
    expect(a.keyId).toBe(b.keyId);
    expect(a.keyId).not.toBe(first.signingKeyId);

    // Snapshots record which key signed them.
    const snap = await maybeOne<{ signing_key_id: string }>(
      `SELECT signing_key_id FROM toggle.ruleset_snapshots WHERE environment_id = $1 ORDER BY version DESC LIMIT 1`,
      [envs.dev],
    );
    expect(snap?.signing_key_id).toBe(first.signingKeyId);

    // Stream events carry the signature, and the SDK verifies them without refetching.
    const abort = new AbortController();
    const streamRes = await sdkStream(
      new Request('http://localhost/api/v1/sdk/stream', { headers: auth, signal: abort.signal }),
      ctx({}),
    );
    const reader = streamRes.body!.getReader();
    let text = '';
    while (!text.includes('event: ruleset')) text += new TextDecoder().decode((await reader.read()).value);
    while (!/event: ruleset\ndata: .*\n\n/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
    abort.abort();
    await reader.cancel().catch(() => {});
    const data = JSON.parse(/event: ruleset\ndata: (.*)\n\n/.exec(text)![1]!) as {
      ruleset: RulesetV1;
      signature: string;
      keyId: string;
    };
    expect(data.keyId).toBe(first.signingKeyId);
    expect(parseSignatureHeader(data.signature)).not.toBeNull();
    expect(await verifyRulesetEd25519(data.ruleset, data.signature, first.signingPublicKey)).toBe(true);

    // Records cached before Ed25519 (HMAC hex, no key id) are re-signed, never served.
    const latest = await getRulesetStore().get(envs.dev, 'server');
    await getRulesetStore().put(envs.dev, 'server', {
      version: latest!.version,
      etag: latest!.etag,
      signature: 'a'.repeat(64),
      payloadJson: latest!.payloadJson,
      publishedAt: latest!.publishedAt,
    });
    const legacy = await sdkRuleset(new Request('http://localhost/api/v1/sdk/ruleset', { headers: auth }), ctx({}));
    const legacyBody = (await legacy.json()) as RulesetV1;
    expect(legacy.headers.get('x-toggle-key-id')).toBe(first.signingKeyId);
    expect(await verifyRulesetEd25519(legacyBody, legacy.headers.get('x-toggle-signature')!, first.signingPublicKey)).toBe(
      true,
    );
    expect(legacy.headers.get('etag')).toBe(await computeRulesetEtag(legacyBody));

    // An SDK pinned to the current key.
    const errors: string[] = [];
    const client = createToggleClient({
      sdkKey: secret,
      baseUrl: 'http://localhost',
      signingPublicKey: first.signingPublicKey,
      refreshIntervalMs: 0,
      telemetry: false,
      onError: (e) => errors.push(e.message),
      fetch: async (input, init) => sdkRuleset(new Request(String(input), init), ctx({})),
    });
    expect((await client.ready()).status).toBe('ready');
    const before = client.getRuleset()!;

    // Rotation: new key, republished ruleset signed only by it.
    const rotated = await rotateEnvironmentSigningKey(envs.dev);
    expect(rotated.keyId).not.toBe(first.signingKeyId);
    const after = await verify();
    expect(after.signingPublicKey).toBe(rotated.publicKey);
    const fresh = await sdkRuleset(new Request('http://localhost/api/v1/sdk/ruleset', { headers: auth }), ctx({}));
    const freshBody = (await fresh.json()) as RulesetV1;
    expect(freshBody.version).toBeGreaterThan(before.version);
    expect(fresh.headers.get('x-toggle-key-id')).toBe(rotated.keyId);
    expect(await verifyRulesetEd25519(freshBody, fresh.headers.get('x-toggle-signature')!, first.signingPublicKey)).toBe(
      false,
    );

    // The pinned SDK refuses the new ruleset, keeps the old one, and says why.
    expect(await client.refresh()).toBe(false);
    expect(canonicalJson(client.getRuleset())).toBe(canonicalJson(before));
    expect(errors.join('\n')).toContain(`signed with key ${rotated.keyId}, but signingPublicKey is key ${first.signingKeyId}`);
    await client.close();

    // An SDK given the new public key accepts it.
    const updated = createToggleClient({
      sdkKey: secret,
      baseUrl: 'http://localhost',
      signingPublicKey: rotated.publicKey,
      refreshIntervalMs: 0,
      telemetry: false,
      fetch: async (input, init) => sdkRuleset(new Request(String(input), init), ctx({})),
    });
    expect((await updated.ready()).status).toBe('ready');
    expect(updated.getRuleset()?.version).toBe(freshBody.version);
    await updated.close();

    // A changed TOGGLE_SIGNING_SECRET cannot open the sealed key: publishing fails loudly.
    const previous = process.env.TOGGLE_SIGNING_SECRET;
    process.env.TOGGLE_SIGNING_SECRET = 'a-different-secret-for-this-test-only';
    try {
      await expect(compileAndPublishEnvironment(envs.prod)).rejects.toBeInstanceOf(SigningKeyUnavailableError);
    } finally {
      if (previous === undefined) delete process.env.TOGGLE_SIGNING_SECRET;
      else process.env.TOGGLE_SIGNING_SECRET = previous;
    }
  });
});
