import type { CompiledFlag, CompiledSegment, RulesetV1 } from './types.ts';
import { ownEntry } from './evaluate.ts';

const encoder = new TextEncoder();

/**
 * Produces deterministic JSON with object keys sorted lexicographically.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let hex = '';
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Computes a quoted strong ETag from the canonical JSON of a ruleset.
 */
export async function computeRulesetEtag(ruleset: RulesetV1): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(canonicalJson(ruleset)));
  return `"v${ruleset.version}-${toHex(digest).slice(0, 16)}"`;
}

// ---------------------------------------------------------------------------
// Ed25519 ruleset signatures
//
// Each environment has its own Ed25519 key pair. The service signs the canonical
// JSON of every ruleset it delivers; SDKs verify with the environment's public key.
// Uses only Web Crypto, so it runs the same on Node 20+, Cloudflare Workers and
// modern browsers.
// ---------------------------------------------------------------------------

/** Algorithm label used in the `X-Toggle-Signature: ed25519=<signature>` header. */
export const SIGNATURE_ALGORITHM = 'ed25519';

const ED25519 = { name: 'Ed25519' } as const;

/** Encodes bytes as unpadded base64url. */
export function base64UrlEncode(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes unpadded (or padded) base64url. Returns null for malformed input. */
export function base64UrlDecode(input: string): Uint8Array | null {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(input)) return null;
  const b64 = input.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  if (b64.length % 4 === 1) return null;
  try {
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export interface SigningKeyPair {
  /** Stable identifier derived from the public key (sent as `X-Toggle-Key-Id`). */
  keyId: string;
  /** Raw 32-byte Ed25519 public key, base64url. Safe to publish. */
  publicKey: string;
  /** PKCS#8 private key, base64url. Secret: store encrypted. */
  privateKey: string;
}

/**
 * Derives the key id for a public key: `ed25519-` followed by the first 16 hex
 * characters of the SHA-256 of the raw key. Lets an SDK tell "signed with a
 * different key" apart from "tampered".
 */
export async function signingKeyId(publicKey: string): Promise<string> {
  const raw = base64UrlDecode(publicKey);
  if (!raw || raw.length !== 32) throw new Error('Signing public key must be 32 raw bytes, base64url-encoded');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', raw as unknown as ArrayBuffer);
  return `ed25519-${toHex(digest).slice(0, 16)}`;
}

/** Generates a new Ed25519 key pair for signing rulesets. */
export async function generateSigningKeyPair(): Promise<SigningKeyPair> {
  const pair = (await globalThis.crypto.subtle.generateKey(ED25519, true, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKey = base64UrlEncode(await globalThis.crypto.subtle.exportKey('raw', pair.publicKey));
  const privateKey = base64UrlEncode(
    (await globalThis.crypto.subtle.exportKey('pkcs8', pair.privateKey)) as ArrayBuffer,
  );
  return { keyId: await signingKeyId(publicKey), publicKey, privateKey };
}

/** Imports a base64url raw Ed25519 public key for verification. */
export async function importSigningPublicKey(publicKey: string): Promise<CryptoKey> {
  const raw = base64UrlDecode(publicKey.trim());
  if (!raw || raw.length !== 32) throw new Error('Signing public key must be 32 raw bytes, base64url-encoded');
  return globalThis.crypto.subtle.importKey('raw', raw as unknown as ArrayBuffer, ED25519, false, ['verify']);
}

/** Imports a base64url PKCS#8 Ed25519 private key for signing. */
export async function importSigningPrivateKey(privateKey: string): Promise<CryptoKey> {
  const der = base64UrlDecode(privateKey.trim());
  if (!der) throw new Error('Signing private key must be PKCS#8, base64url-encoded');
  return globalThis.crypto.subtle.importKey('pkcs8', der as unknown as ArrayBuffer, ED25519, false, ['sign']);
}

/**
 * Signs the canonical JSON of a ruleset with Ed25519.
 * Returns the bare base64url signature (64 bytes encoded).
 */
export async function signRulesetEd25519(ruleset: RulesetV1, privateKey: CryptoKey | string): Promise<string> {
  const key = typeof privateKey === 'string' ? await importSigningPrivateKey(privateKey) : privateKey;
  const sig = await globalThis.crypto.subtle.sign(ED25519, key, encoder.encode(canonicalJson(ruleset)));
  return base64UrlEncode(sig);
}

/**
 * Verifies an Ed25519 signature over the canonical JSON of a ruleset.
 * Accepts the bare base64url signature or the full header value (`ed25519=<sig>`).
 * Never throws: malformed keys or signatures verify as false.
 */
export async function verifyRulesetEd25519(
  ruleset: RulesetV1,
  signature: string,
  publicKey: CryptoKey | string,
): Promise<boolean> {
  try {
    const parsed = parseSignatureHeader(signature);
    const bare = parsed ? parsed.signature : signature;
    const sigBytes = base64UrlDecode(bare);
    if (!sigBytes || sigBytes.length !== 64) return false;
    const key = typeof publicKey === 'string' ? await importSigningPublicKey(publicKey) : publicKey;
    return await globalThis.crypto.subtle.verify(
      ED25519,
      key,
      sigBytes as unknown as ArrayBuffer,
      encoder.encode(canonicalJson(ruleset)) as unknown as ArrayBuffer,
    );
  } catch {
    return false;
  }
}

/** Formats the `X-Toggle-Signature` header value: `ed25519=<base64url signature>`. */
export function formatSignatureHeader(signature: string): string {
  return `${SIGNATURE_ALGORITHM}=${signature}`;
}

/**
 * Parses an `X-Toggle-Signature` header value. Returns null unless it is
 * `ed25519=<base64url>`; other algorithms (including the retired HMAC hex format) are refused.
 */
export function parseSignatureHeader(value: string | null | undefined): { algorithm: 'ed25519'; signature: string } | null {
  if (!value) return null;
  const trimmed = value.trim();
  const eq = trimmed.indexOf('=');
  if (eq === -1) return null;
  const algorithm = trimmed.slice(0, eq).toLowerCase();
  const signature = trimmed.slice(eq + 1);
  if (algorithm !== SIGNATURE_ALGORITHM || !/^[A-Za-z0-9_-]+$/.test(signature)) return null;
  return { algorithm: 'ed25519', signature };
}

/**
 * Filters a server ruleset down to only flags marked `clientSideAvailable: true`,
 * and strips segments that are not referenced by any client-available flag.
 * Client-side SDK keys must never receive server-only flags or internal segments.
 */
export function filterRulesetForClient(ruleset: RulesetV1): RulesetV1 {
  const clientFlags: Record<string, CompiledFlag> = {};
  const referencedSegments = new Set<string>();

  for (const [key, flag] of Object.entries(ruleset.flags)) {
    if (!flag.clientSideAvailable) continue;
    clientFlags[key] = flag;
    for (const rule of flag.rules) {
      for (const clause of rule.clauses) {
        if (clause.operator === 'segment_match' || clause.operator === 'not_segment_match') {
          for (const val of clause.values) {
            if (typeof val === 'string') referencedSegments.add(val);
          }
        }
      }
    }
  }

  // Segments can reference other segments; include everything reachable so the
  // client evaluates exactly like the server for the flags it receives.
  const clientSegments: Record<string, CompiledSegment> = {};
  const queue = Array.from(referencedSegments);
  while (queue.length > 0) {
    const segKey = queue.pop()!;
    if (ownEntry(clientSegments, segKey)) continue;
    const seg = ownEntry(ruleset.segments, segKey);
    if (!seg) continue;
    clientSegments[segKey] = seg;
    for (const rule of seg.rules) {
      for (const clause of rule.clauses) {
        if (clause.operator === 'segment_match' || clause.operator === 'not_segment_match') {
          for (const val of clause.values) {
            if (typeof val === 'string' && !clientSegments[val]) queue.push(val);
          }
        }
      }
    }
  }

  return {
    ...ruleset,
    flags: clientFlags,
    segments: clientSegments,
  };
}
