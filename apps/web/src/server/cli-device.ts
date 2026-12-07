import { randomInt } from 'node:crypto';
import type { Role } from '../lib/api-types.ts';
import { effectiveRole, type AuthContext, type OrgAccess } from './access.ts';
import { createApiToken } from './api-tokens.ts';
import { randomToken, sha256Hex } from './crypto.ts';
import { exec, isUniqueViolation, maybeOne } from './db.ts';
import { config, PRODUCT } from './env.ts';
import { HttpError, conflict, notFound } from './errors.ts';
import { newId } from './ids.ts';
import type { OrgRow } from './platform.ts';

/*
 * Device authorization for `toggle login` (the shape of RFC 8628, with
 * Toggle's own error envelope).
 *
 * 1. The CLI asks for a device code and a short user code.
 * 2. The user opens /cli/authorize?code=ABCD-EFGH in a signed-in browser and
 *    approves or denies.
 * 3. The CLI polls with the device code. Once approved, the first poll mints
 *    a personal API token and returns it; the device code is then spent.
 *
 * Both codes are stored as SHA-256 hashes. The token is minted at collection
 * time, so no usable secret ever sits in this table.
 */

export const DEVICE_CODE_TTL_SECONDS = 600;
export const DEVICE_POLL_INTERVAL_SECONDS = 2;

// No vowels (no accidental words) and no look-alikes such as 0/O or 1/I.
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';
const USER_CODE_LENGTH = 8;

export function normalizeUserCode(raw: string | null | undefined): string | null {
  const letters = (raw ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  if (letters.length !== USER_CODE_LENGTH) return null;
  for (const ch of letters) if (!USER_CODE_ALPHABET.includes(ch)) return null;
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

function newUserCode(): string {
  let out = '';
  for (let i = 0; i < USER_CODE_LENGTH; i++) out += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

const hashUserCode = (code: string) => sha256Hex(`user:${code}`);
const hashDeviceCode = (code: string) => sha256Hex(`device:${code.trim()}`);

export function cleanClientName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
}

export async function createDeviceAuthorization(origin: string, clientName: string) {
  const now = Date.now();
  // Housekeeping: rows are useless a day after they expire.
  await exec('DELETE FROM toggle.cli_device_codes WHERE expires_at < $1', [now - 24 * 60 * 60 * 1000]);

  const deviceCode = randomToken(32);
  for (let attempt = 0; ; attempt++) {
    const userCode = newUserCode();
    try {
      await exec(
        `INSERT INTO toggle.cli_device_codes
           (id, device_code_hash, user_code_hash, client_name, status, created_at, expires_at)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6)`,
        [newId('dev'), hashDeviceCode(deviceCode), hashUserCode(userCode), clientName, now, now + DEVICE_CODE_TTL_SECONDS * 1000],
      );
      return {
        deviceCode,
        userCode,
        verificationUrl: `${origin}/cli/authorize?code=${userCode}`,
        expiresIn: DEVICE_CODE_TTL_SECONDS,
        interval: DEVICE_POLL_INTERVAL_SECONDS,
      };
    } catch (err) {
      if (attempt < 4 && isUniqueViolation(err)) continue;
      throw err;
    }
  }
}

interface DeviceRow {
  id: string;
  client_name: string;
  status: 'pending' | 'approved' | 'denied' | 'consumed';
  org_id: string | null;
  user_id: string | null;
  expires_at: number;
}

const expiredToken = () =>
  new HttpError(410, 'expired_token', 'This sign-in code has expired or was already used. Run `toggle login` again.');

/** What the approval page shows for a user code. */
export async function lookupDeviceRequest(rawUserCode: string) {
  const userCode = normalizeUserCode(rawUserCode);
  if (!userCode) throw notFound('That code does not look right. Check it against the one in your terminal.');
  const row = await maybeOne<DeviceRow>(
    'SELECT id, client_name, status, org_id, user_id, expires_at FROM toggle.cli_device_codes WHERE user_code_hash = $1',
    [hashUserCode(userCode)],
  );
  if (!row) throw notFound('No sign-in is waiting for that code. Check it against the one in your terminal.');
  const expired = row.expires_at <= Date.now();
  return {
    userCode,
    clientName: row.client_name,
    status: expired && row.status === 'pending' ? 'expired' : row.status,
    expiresAt: row.expires_at,
  };
}

/** Approve or deny a waiting CLI sign-in for the signed-in user's current org. */
export async function decideDeviceRequest(
  auth: AuthContext,
  access: OrgAccess,
  rawUserCode: string,
  decision: 'approve' | 'deny',
): Promise<{ status: 'approved' | 'denied' }> {
  const userCode = normalizeUserCode(rawUserCode);
  if (!userCode) throw notFound('That code does not look right. Check it against the one in your terminal.');
  const now = Date.now();
  const status = decision === 'approve' ? 'approved' : 'denied';
  const changed = await exec(
    `UPDATE toggle.cli_device_codes
        SET status = $2, org_id = $3, user_id = $4, decided_at = $5
      WHERE user_code_hash = $1 AND status = 'pending' AND expires_at > $5`,
    [hashUserCode(userCode), status, access.org.id, auth.user.id, now],
  );
  if (changed === 0) {
    const current = await lookupDeviceRequest(userCode);
    if (current.status === 'expired') throw expiredToken();
    throw conflict('This sign-in was already answered. Run `toggle login` again if you need a new one.');
  }
  return { status };
}

/** The CLI's poll. Returns the token exactly once, after approval. */
export async function exchangeDeviceCode(deviceCode: string) {
  const row = await maybeOne<DeviceRow>(
    'SELECT id, client_name, status, org_id, user_id, expires_at FROM toggle.cli_device_codes WHERE device_code_hash = $1',
    [hashDeviceCode(deviceCode)],
  );
  if (!row || row.status === 'consumed' || row.expires_at <= Date.now()) throw expiredToken();
  if (row.status === 'pending') {
    throw new HttpError(428, 'authorization_pending', 'Waiting for you to approve this sign-in in the browser');
  }
  if (row.status === 'denied') throw accessDenied();

  // Spend the code before minting, so two racing polls cannot both get a token.
  const spent = await exec(
    `UPDATE toggle.cli_device_codes SET status = 'consumed' WHERE id = $1 AND status = 'approved'`,
    [row.id],
  );
  if (spent === 0 || !row.org_id || !row.user_id) throw expiredToken();

  const member = await maybeOne<{
    email: string;
    name: string;
    membership_role: string;
    role_override: string | null;
    org: OrgRow;
  }>(
    `SELECT u.email, u.name, m.role AS membership_role, r.role AS role_override,
            jsonb_build_object(
              'id', o.id, 'slug', o.slug, 'name', o.name,
              'plan', coalesce(s.plan, 'free'),
              'subscription_status', s.status,
              'seats', s.seats,
              'cancel_at_period_end', coalesce(s.cancel_at_period_end, false),
              'current_period_end', s.current_period_end
            ) AS org
       FROM x1991.memberships m
       JOIN x1991.users u ON u.id = m.user_id
       JOIN x1991.organizations o ON o.id = m.org_id AND o.deleted_at IS NULL
       LEFT JOIN x1991.subscriptions s ON s.org_id = o.id AND s.product = $3
       LEFT JOIN toggle.member_roles r ON r.org_id = m.org_id AND r.user_id = m.user_id
      WHERE m.org_id = $1 AND m.user_id = $2`,
    [row.org_id, row.user_id, PRODUCT],
  );
  if (!member) throw accessDenied();

  const role: Role = effectiveRole(member.membership_role, member.role_override);
  const auth: AuthContext = {
    mode: config.authMode,
    user: { id: row.user_id, email: member.email, name: member.name },
    org: member.org,
    providerRole: member.membership_role,
    role,
  };
  const { token, secret } = await createApiToken(
    auth,
    { org: member.org, role },
    { kind: 'personal', name: `CLI on ${row.client_name || 'an unnamed device'}` },
    { via: 'through CLI sign-in' },
  );
  await exec('UPDATE toggle.cli_device_codes SET token_id = $2 WHERE id = $1', [row.id, token.id]);

  return { token: secret, org: { slug: member.org.slug, name: member.org.name }, role };
}

function accessDenied() {
  return new HttpError(403, 'access_denied', 'This sign-in was denied in the browser');
}
