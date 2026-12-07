import { authenticateSdkRequest, corsPreflight, buildQuotaHeaders, getPublishedRuleset, route } from '../shared.ts';

export const GET = route(
  async (req) => {
    const sdk = await authenticateSdkRequest(req);
    const snapshot = await getPublishedRuleset(sdk.environmentId, sdk.kind);
    const quotaHeaders = await buildQuotaHeaders(sdk);

    const headers: Record<string, string> = {
      ETag: snapshot.etag,
      // Ed25519 over the canonical JSON of the body: `ed25519=<base64url>`.
      'X-Toggle-Signature': snapshot.signature,
      'X-Toggle-Key-Id': snapshot.keyId,
      'X-Toggle-Ruleset-Version': String(snapshot.version),
      'Cache-Control': 'public, max-age=5, stale-while-revalidate=25',
      Vary: 'Authorization, X-Toggle-Key',
      ...quotaHeaders,
    };

    const ifNoneMatch = req.headers.get('if-none-match');
    if (ifNoneMatch && ifNoneMatch.trim() === snapshot.etag) {
      return new Response(null, { status: 304, headers });
    }

    return new Response(snapshot.payloadJson, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        ...headers,
      },
    });
  },
  { csrf: false, cors: true },
);

export const OPTIONS = corsPreflight;
