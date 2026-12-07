/**
 * Strict semantic version parser and comparator (`major.minor.patch[-prerelease][+build]`).
 * Build metadata (+...) is ignored during precedence comparison per SemVer 2.0.0.
 */

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: Array<number | string>;
}

const SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const preRaw = match[4];
  const prerelease: Array<number | string> = preRaw
    ? preRaw.split('.').map((part) => (/^(0|[1-9]\d*)$/.test(part) ? Number(part) : part))
    : [];
  return { major, minor, patch, prerelease };
}

/**
 * Returns -1 if a < b, 0 if a == b, 1 if a > b.
 */
export function compareSemver(a: ParsedSemver, b: ParsedSemver): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;

  const aLen = a.prerelease.length;
  const bLen = b.prerelease.length;
  if (aLen === 0 && bLen === 0) return 0;
  // A normal version has higher precedence than a pre-release version.
  if (aLen === 0) return 1;
  if (bLen === 0) return -1;

  const max = Math.max(aLen, bLen);
  for (let i = 0; i < max; i++) {
    const ap = a.prerelease[i];
    const bp = b.prerelease[i];
    if (ap === undefined) return -1;
    if (bp === undefined) return 1;
    if (ap === bp) continue;
    const aNum = typeof ap === 'number';
    const bNum = typeof bp === 'number';
    if (aNum && bNum) return ap < bp ? -1 : 1;
    // Numeric identifiers always have lower precedence than non-numeric identifiers.
    if (aNum !== bNum) return aNum ? -1 : 1;
    return String(ap) < String(bp) ? -1 : 1;
  }
  return 0;
}
