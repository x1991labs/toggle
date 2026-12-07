/**
 * Toggle release gates. Only the exact value `1` opens a gate.
 *
 *   gate                 variable                     unset means
 *   -------------------  ---------------------------  ---------------------------------------
 *   public registration  TOGGLE_PUBLIC_REGISTRATION   closed in strict production, open in dev
 *   SDK delivery         TOGGLE_SDK_DELIVERY          closed in strict production, open in dev
 *   live billing         TOGGLE_ALLOW_LIVE_BILLING    closed everywhere
 */

export type GateEnv = Record<string, string | undefined>;

export const GATES = ['publicRegistration', 'sdkDelivery', 'liveBilling'] as const;
export type Gate = (typeof GATES)[number];

export const GATE_VARIABLES: Record<Gate, string> = {
  publicRegistration: 'TOGGLE_PUBLIC_REGISTRATION',
  sdkDelivery: 'TOGGLE_SDK_DELIVERY',
  liveBilling: 'TOGGLE_ALLOW_LIVE_BILLING',
};

export function isStrictProductionEnv(env: GateEnv): boolean {
  return env.NODE_ENV === 'production' && env.TOGGLE_LOCAL_PREVIEW !== '1';
}

function flag(env: GateEnv, name: string, unset: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return unset;
  return raw.trim() === '1';
}

export function publicRegistrationOpen(env: GateEnv = process.env): boolean {
  return flag(env, GATE_VARIABLES.publicRegistration, !isStrictProductionEnv(env));
}

export function sdkDeliveryEnabled(env: GateEnv = process.env): boolean {
  if (env.TOGGLE_DELIVERY_DISABLED === '1') return false;
  return flag(env, GATE_VARIABLES.sdkDelivery, !isStrictProductionEnv(env));
}

export function liveBillingAllowed(env: GateEnv = process.env): boolean {
  return flag(env, GATE_VARIABLES.liveBilling, false);
}

export function resolveGates(env: GateEnv = process.env): Record<Gate, boolean> {
  return {
    publicRegistration: publicRegistrationOpen(env),
    sdkDelivery: sdkDeliveryEnabled(env),
    liveBilling: liveBillingAllowed(env),
  };
}

export function registrationAllowed(email: string, env: GateEnv = process.env): boolean {
  if (publicRegistrationOpen(env)) return true;
  const address = email.trim().toLowerCase();
  if (!address.includes('@')) return false;
  const entries = (env.TOGGLE_REGISTRATION_ALLOWLIST ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  return entries.some((entry) => (entry.startsWith('@') ? address.endsWith(entry) : entry === address));
}

export function signUpRedirect(pathname: string, env: GateEnv = process.env): string | null {
  if (publicRegistrationOpen(env)) return null;
  return pathname === '/sign-up' || pathname.startsWith('/sign-up/') ? '/sign-in' : null;
}
