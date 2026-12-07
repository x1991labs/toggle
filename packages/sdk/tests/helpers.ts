import {
  formatSignatureHeader,
  generateSigningKeyPair,
  signRulesetEd25519,
  type CompiledFlag,
  type RulesetV1,
  type SigningKeyPair,
} from '@x1991/toggle-engine';

export function boolFlag(key: string, overrides: Partial<CompiledFlag> = {}): CompiledFlag {
  return {
    key,
    valueType: 'boolean',
    enabled: true,
    offVariation: 'off',
    defaultServe: { kind: 'variation', variation: 'on' },
    variations: [
      { key: 'on', value: true },
      { key: 'off', value: false },
    ],
    targets: {},
    rules: [],
    prerequisites: [],
    salt: `salt-${key}`,
    version: 1,
    clientSideAvailable: true,
    ...overrides,
  };
}

export function makeRuleset(version: number, enabled = true, extraFlags: Record<string, CompiledFlag> = {}): RulesetV1 {
  return {
    schema: 'toggle.ruleset/v1',
    projectKey: 'app',
    environmentKey: 'production',
    version,
    generatedAt: `2026-12-05T00:00:${String(version % 60).padStart(2, '0')}.000Z`,
    segments: {},
    flags: {
      'new-nav': boolFlag('new-nav', { enabled, version }),
      ...extraFlags,
    },
  };
}

/** A ruleset with `count` boolean flags named flag-0 .. flag-(count-1). */
export function manyFlags(version: number, count: number): RulesetV1 {
  const flags: Record<string, CompiledFlag> = {};
  for (let i = 0; i < count; i++) flags[`flag-${i}`] = boolFlag(`flag-${i}`);
  return { ...makeRuleset(version), flags };
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers as Record<string, string> | undefined) },
  });
}

/** An SSE response that sends `chunks` and then ends (like the server's 25 s rotation). */
export function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

export function rulesetEvent(ruleset: RulesetV1, signature?: { signature: string; keyId?: string }): string {
  return `event: ruleset\ndata: ${JSON.stringify({ version: ruleset.version, ruleset, ...signature })}\n\n`;
}

let sharedKeys: Promise<SigningKeyPair> | null = null;
/** One Ed25519 key pair shared by a test file (generation is cheap, but there is no need to repeat it). */
export function testKeys(): Promise<SigningKeyPair> {
  sharedKeys ??= generateSigningKeyPair();
  return sharedKeys;
}

/** Signs a ruleset like the server does: `{ signature: 'ed25519=...', keyId }`. */
export async function signFor(ruleset: RulesetV1, keys: SigningKeyPair): Promise<{ signature: string; keyId: string }> {
  return { signature: formatSignatureHeader(await signRulesetEd25519(ruleset, keys.privateKey)), keyId: keys.keyId };
}

/** Response headers of a signed ruleset response. */
export async function signedHeaders(ruleset: RulesetV1, keys: SigningKeyPair): Promise<Record<string, string>> {
  const { signature, keyId } = await signFor(ruleset, keys);
  return { 'X-Toggle-Signature': signature, 'X-Toggle-Key-Id': keyId };
}

/** Lets pending promise chains run without advancing fake time. */
export async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}
