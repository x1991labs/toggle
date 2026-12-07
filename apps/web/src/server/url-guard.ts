import { badRequest } from './errors.ts';
import { config } from './env.ts';

/*
 * Outgoing request guard for user-supplied URLs (webhooks, Slack).
 *
 * In production only public https endpoints are accepted: no IP literals in
 * private, loopback, link-local or reserved ranges, no single-label or
 * internal hostnames, no credentials in the URL. In development, plain http is
 * allowed for localhost so a local receiver can be tested.
 *
 * The WHATWG URL parser already normalises odd IPv4 spellings (2130706433,
 * 0x7f.1, 017700000001) to dotted decimal, so checking the parsed hostname
 * covers them. Redirects are not followed when sending (see integrations.ts).
 */

const V4_BLOCKED: Array<[number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10.0.0.0/8
  [0x64400000, 10], // 100.64.0.0/10 carrier-grade NAT
  [0x7f000000, 8], // 127.0.0.0/8 loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local (cloud metadata)
  [0xac100000, 12], // 172.16.0.0/12
  [0xc0000000, 24], // 192.0.0.0/24 IETF protocol assignments
  [0xc0000200, 24], // 192.0.2.0/24 TEST-NET-1
  [0xc0a80000, 16], // 192.168.0.0/16
  [0xc6120000, 15], // 198.18.0.0/15 benchmarking
  [0xc6336400, 24], // 198.51.100.0/24 TEST-NET-2
  [0xcb007100, 24], // 203.0.113.0/24 TEST-NET-3
  [0xe0000000, 4], // 224.0.0.0/4 multicast
  [0xf0000000, 4], // 240.0.0.0/4 reserved + broadcast
];

function parseV4(host: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

function v4Blocked(n: number): boolean {
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((n & mask) >>> 0) === base;
  });
}

function parseV6(host: string): number[] | null {
  let h = host.toLowerCase();
  if (h.includes('%')) return null; // zone ids are never public
  // Trailing dotted IPv4 (::ffff:1.2.3.4); the URL parser usually rewrites it to hex.
  const v4Tail = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(h);
  if (v4Tail) {
    const n = parseV4(v4Tail[1]!);
    if (n === null) return null;
    h = `${h.slice(0, -v4Tail[1]!.length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = h.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function v6Blocked(g: number[]): boolean {
  const allZeroUntil = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (allZeroUntil(8)) return true; // ::
  if (allZeroUntil(7) && g[7] === 1) return true; // ::1
  const embeddedV4 = ((g[6]! << 16) | g[7]!) >>> 0;
  if (allZeroUntil(5) && g[5] === 0xffff) return v4Blocked(embeddedV4); // ::ffff:a.b.c.d
  if (allZeroUntil(6)) return true; // deprecated IPv4-compatible ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4Blocked(embeddedV4); // NAT64
  if (g[0] === 0x2002) return v4Blocked(((g[1]! << 16) | g[2]!) >>> 0); // 6to4
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  return false;
}

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home.arpa', '.corp'];

/** True when the hostname is not a public internet address. */
export function isPrivateHost(rawHost: string): boolean {
  let host = rawHost.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (!host) return true;
  const v4 = parseV4(host);
  if (v4 !== null) return v4Blocked(v4);
  if (host.includes(':')) {
    const v6 = parseV6(host);
    return v6 === null ? true : v6Blocked(v6);
  }
  if (host === 'localhost' || !host.includes('.')) return true;
  return INTERNAL_SUFFIXES.some((s) => host.endsWith(s));
}

function isLocalDevHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
}

export interface UrlGuardOptions {
  /** Treat the check as production (strict). Defaults to the running mode. */
  production?: boolean;
}

/** Returns a reason the URL may not be used, or null when it is acceptable. */
export function webhookUrlProblem(raw: string, options: UrlGuardOptions = {}): string | null {
  const production = options.production ?? config.isStrictProduction;
  if (raw.length > 2048) return 'The URL is too long (2048 characters at most).';
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return 'Enter a full URL, starting with https://';
  }
  if (url.username || url.password) return 'Remove the username and password from the URL.';
  if (url.protocol === 'http:') {
    if (!production && isLocalDevHost(url.hostname)) return null;
    return 'Use an https:// URL. Plain http is only allowed for localhost during development.';
  }
  if (url.protocol !== 'https:') return 'Use an https:// URL.';
  if (production && isPrivateHost(url.hostname)) {
    return 'That address is private or local. Use a public https endpoint.';
  }
  return null;
}

export function assertWebhookUrl(raw: string, options: UrlGuardOptions = {}): string {
  const problem = webhookUrlProblem(raw, options);
  if (problem) throw badRequest(problem);
  return new URL(raw.trim()).toString();
}

const SLACK_HOOK = /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/;

export function isSlackWebhookUrl(raw: string): boolean {
  return SLACK_HOOK.test(raw.trim());
}

export function assertSlackWebhookUrl(raw: string): string {
  const url = raw.trim();
  if (!isSlackWebhookUrl(url)) {
    throw badRequest(
      'That is not a Slack incoming webhook URL. It should look like https://hooks.slack.com/services/T000/B000/XXXX.',
    );
  }
  return url;
}

/** Shows enough of a Slack webhook URL to recognise it without revealing the token. */
export function maskSlackUrl(raw: string): string {
  const parts = raw.trim().replace(/^https:\/\//, '').split('/');
  const token = parts[parts.length - 1] ?? '';
  const team = parts[2] ?? '';
  return `hooks.slack.com/services/${team}/…/…${token.slice(-4)}`;
}
