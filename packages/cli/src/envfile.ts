import { spawnSync } from 'node:child_process';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function assertEnvName(name: string): void {
  if (!NAME_RE.test(name)) throw new Error(`"${name}" is not a valid environment variable name.`);
}

function lineMatcher(name: string): RegExp {
  return new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
}

/**
 * Sets NAME=value in a dotenv file: replaces every existing assignment of NAME (keeping the first
 * position), or appends it. Other lines are left untouched. Returns whether it replaced or added.
 */
export async function upsertEnvVar(path: string, name: string, value: string): Promise<'added' | 'replaced'> {
  assertEnvName(name);
  if (/[\r\n]/.test(value)) throw new Error('Refusing to write a value that contains a newline.');
  let existing = '';
  let exists = true;
  try {
    existing = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    exists = false;
  }
  const matcher = lineMatcher(name);
  const lines = existing.length ? existing.split(/\r?\n/) : [];
  const trailingNewline = existing.endsWith('\n');
  if (trailingNewline) lines.pop();
  let replaced = false;
  const out: string[] = [];
  for (const line of lines) {
    if (matcher.test(line)) {
      if (!replaced) out.push(`${name}=${value}`);
      replaced = true;
    } else {
      out.push(line);
    }
  }
  if (!replaced) out.push(`${name}=${value}`);
  await writeFile(path, `${out.join('\n')}\n`, exists ? {} : { mode: 0o600 });
  if (!exists) await chmod(path, 0o600);
  return replaced ? 'replaced' : 'added';
}

/** Reads NAME from a dotenv file. Returns undefined when the file or the variable is missing. */
export async function readEnvVar(path: string, name: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  return parseEnvVar(text, name);
}

export function parseEnvVar(text: string, name: string): string | undefined {
  const matcher = lineMatcher(name);
  let found: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (!matcher.test(line)) continue;
    let value = line.slice(line.indexOf('=') + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      // Unquoted values may carry a trailing comment.
      value = value.replace(/\s+#.*$/, '');
    }
    found = value;
  }
  return found;
}

export type GitIgnoreStatus = 'ignored' | 'not-ignored' | 'unknown';

export type GitCheck = (file: string, cwd: string) => GitIgnoreStatus;

/** Uses `git check-ignore` to tell whether a file would be kept out of commits. */
export const gitCheckIgnore: GitCheck = (file, cwd) => {
  const abs = resolve(cwd, file);
  const result = spawnSync('git', ['check-ignore', '-q', '--', abs], { cwd: dirname(abs), stdio: 'ignore' });
  if (result.error) return 'unknown';
  if (result.status === 0) return 'ignored';
  if (result.status === 1) return 'not-ignored';
  return 'unknown';
};
