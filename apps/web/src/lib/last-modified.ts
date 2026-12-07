import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * When a page last changed, from the files it is built from. Uses the newest
 * git commit that touched any of them, or the newest file modification time for
 * files git doesn't know yet. Runs at build time (the sitemap and pages are
 * prerendered); returns undefined when neither is available.
 *
 * Paths are relative to the web app directory (apps/web).
 */
export function lastModifiedOf(files: readonly string[]): Date | undefined {
  const appDir = /* turbopackIgnore: true */ process.cwd();
  const absolute = files.map((f) => path.resolve(/* turbopackIgnore: true */ appDir, f)).filter((f) => existsSync(/* turbopackIgnore: true */ f));
  if (absolute.length === 0) return undefined;

  let newest: Date | undefined;
  const consider = (d: Date | undefined) => {
    if (d && !Number.isNaN(d.getTime()) && (!newest || d > newest)) newest = d;
  };

  let committed = false;
  try {
    // `:(literal)` so folder names like `[slug]` and `(site)` are not read as globs.
    const pathspecs = absolute.map((f) => `:(literal)${f}`);
    const out = execFileSync('git', ['log', '-1', '--format=%cI', '--', ...pathspecs], {
      cwd: appDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
    if (out) {
      consider(new Date(out));
      committed = true;
    }
  } catch {
    // No git (for example at runtime on Workers): fall back to file times.
  }

  if (!committed) {
    for (const file of absolute) {
      try {
        consider(statSync(/* turbopackIgnore: true */ file).mtime);
      } catch {
        // ignore unreadable files
      }
    }
  }
  return newest;
}
