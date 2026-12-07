import {
  base64UrlDecode,
  base64UrlEncode,
  generateSigningKeyPair,
  importSigningPrivateKey,
  type SigningKeyPair,
} from '@x1991/toggle-engine';
import { exec, maybeOne } from './db.ts';
import { config } from './env.ts';

/**
 * Per-environment Ed25519 keys that sign delivered rulesets.
 *
 * The public key is stored plain in `toggle.environments.signing_public_key` and
 * shown to customers, who pin it in their SDKs. The private key is sealed with
 * AES-256-GCM under a key derived from TOGGLE_SIGNING_SECRET with HKDF-SHA256 and
 * a label used for nothing else, with the environment id as additional data so a
 * sealed key cannot be moved to another environment. Web Crypto only, so this runs
 * unchanged on Cloudflare Workers.
 */

const encoder = new TextEncoder();
const HKDF_SALT = 'toggle.environments.signing_private_key_enc';
const HKDF_INFO = 'toggle:ruleset-signing-key-wrap:v1';
const SEAL_VERSION = 'v1';

export class SigningKeyUnavailableError extends Error {
  constructor(environmentId: string) {
    super(
      `The ruleset signing key for environment ${environmentId} cannot be decrypted. ` +
        'TOGGLE_SIGNING_SECRET probably changed since the key was created. Restore the old secret, ' +
        'or rotate the environment key with rotateEnvironmentSigningKey() and give SDKs the new public key.',
    );
    this.name = 'SigningKeyUnavailableError';
  }
}

export interface EnvironmentSigningKey {
  keyId: string;
  publicKey: string;
}

export interface EnvironmentSigner extends EnvironmentSigningKey {
  privateKey: CryptoKey;
}

interface SigningKeyRow {
  signing_public_key: string | null;
  signing_key_id: string | null;
  signing_private_key_enc: string | null;
}

let wrapKeyCache: { secret: string; key: Promise<CryptoKey> } | null = null;

function wrappingKey(): Promise<CryptoKey> {
  const secret = config.signingSecret;
  if (wrapKeyCache?.secret === secret) return wrapKeyCache.key;
  const key = (async () => {
    const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode(HKDF_SALT), info: encoder.encode(HKDF_INFO) },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  })();
  wrapKeyCache = { secret, key };
  return key;
}

const additionalData = (environmentId: string) => encoder.encode(`toggle.environment:${environmentId}`);

/** Seals a base64url PKCS#8 private key as `v1.<iv>.<ciphertext>` (base64url parts). */
export async function sealPrivateKey(environmentId: string, privateKey: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: additionalData(environmentId) },
    await wrappingKey(),
    encoder.encode(privateKey),
  );
  return `${SEAL_VERSION}.${base64UrlEncode(iv)}.${base64UrlEncode(ciphertext)}`;
}

/** Opens a sealed private key. Throws SigningKeyUnavailableError if it cannot. */
export async function openPrivateKey(environmentId: string, sealed: string): Promise<string> {
  const [version, ivPart, ctPart] = sealed.split('.');
  const iv = ivPart ? base64UrlDecode(ivPart) : null;
  const ct = ctPart ? base64UrlDecode(ctPart) : null;
  if (version !== SEAL_VERSION || !iv || !ct) throw new SigningKeyUnavailableError(environmentId);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as unknown as ArrayBuffer, additionalData: additionalData(environmentId) },
      await wrappingKey(),
      ct as unknown as ArrayBuffer,
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new SigningKeyUnavailableError(environmentId);
  }
}

// Imported private keys, by environment and key id. Bounded; holds no DB handles.
const signerCache = new Map<string, Promise<CryptoKey>>();
const SIGNER_CACHE_MAX = 256;

function cachedPrivateKey(environmentId: string, keyId: string, sealed: string): Promise<CryptoKey> {
  // A changed TOGGLE_SIGNING_SECRET must fail the same way in warm and cold isolates.
  if (wrapKeyCache && wrapKeyCache.secret !== config.signingSecret) signerCache.clear();
  const cacheKey = `${environmentId}:${keyId}`;
  let key = signerCache.get(cacheKey);
  if (!key) {
    if (signerCache.size >= SIGNER_CACHE_MAX) signerCache.clear();
    key = openPrivateKey(environmentId, sealed).then(importSigningPrivateKey);
    key.catch(() => signerCache.delete(cacheKey));
    signerCache.set(cacheKey, key);
  }
  return key;
}

async function readKeyRow(environmentId: string): Promise<SigningKeyRow | undefined> {
  return maybeOne<SigningKeyRow>(
    `SELECT signing_public_key, signing_key_id, signing_private_key_enc
       FROM toggle.environments WHERE id = $1`,
    [environmentId],
  );
}

async function storeKey(environmentId: string, pair: SigningKeyPair, onlyIfMissing: boolean): Promise<boolean> {
  const sealed = await sealPrivateKey(environmentId, pair.privateKey);
  const changed = await exec(
    `UPDATE toggle.environments
        SET signing_public_key = $2, signing_key_id = $3, signing_private_key_enc = $4, signing_key_created_at = $5
      WHERE id = $1${onlyIfMissing ? ' AND signing_public_key IS NULL' : ''}`,
    [environmentId, pair.publicKey, pair.keyId, sealed, Date.now()],
  );
  return changed > 0;
}

/**
 * Returns the environment's signer, creating its key pair on first use.
 * Concurrent first uses agree on one key: only the first write wins.
 */
export async function getEnvironmentSigner(environmentId: string): Promise<EnvironmentSigner> {
  let row = await readKeyRow(environmentId);
  if (!row) throw new Error(`Environment ${environmentId} not found`);
  if (!row.signing_public_key || !row.signing_key_id || !row.signing_private_key_enc) {
    await storeKey(environmentId, await generateSigningKeyPair(), true);
    row = await readKeyRow(environmentId);
  }
  if (!row?.signing_public_key || !row.signing_key_id || !row.signing_private_key_enc) {
    throw new Error(`Could not create a signing key for environment ${environmentId}`);
  }
  return {
    keyId: row.signing_key_id,
    publicKey: row.signing_public_key,
    privateKey: await cachedPrivateKey(environmentId, row.signing_key_id, row.signing_private_key_enc),
  };
}

/** Returns the environment's public key and key id, creating the key pair if needed. */
export async function getEnvironmentSigningKey(environmentId: string): Promise<EnvironmentSigningKey> {
  const row = await readKeyRow(environmentId);
  if (row?.signing_public_key && row.signing_key_id) {
    return { keyId: row.signing_key_id, publicKey: row.signing_public_key };
  }
  const signer = await getEnvironmentSigner(environmentId);
  return { keyId: signer.keyId, publicKey: signer.publicKey };
}

/**
 * Replaces an environment's signing key and republishes its ruleset, so every
 * delivery from then on is signed with the new key only. Nothing signs with the
 * old key again: SDKs pinned to the old public key reject new rulesets (keeping
 * the last one they verified) until they are given the new public key.
 *
 * Internal: there is no UI or API route for this yet.
 */
export async function rotateEnvironmentSigningKey(environmentId: string): Promise<EnvironmentSigningKey> {
  const row = await readKeyRow(environmentId);
  if (!row) throw new Error(`Environment ${environmentId} not found`);
  const pair = await generateSigningKeyPair();
  await storeKey(environmentId, pair, false);
  for (const key of signerCache.keys()) {
    if (key.startsWith(`${environmentId}:`)) signerCache.delete(key);
  }
  const { compileAndPublishEnvironment } = await import('./compiler.ts');
  await compileAndPublishEnvironment(environmentId);
  return { keyId: pair.keyId, publicKey: pair.publicKey };
}
