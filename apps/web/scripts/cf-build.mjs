import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_DIR = path.join(APP_DIR, '.open-next');
const EMPTY_ENV = 'export const production = {};\nexport const development = {};\nexport const test = {};\n';

const SECRET_NAMES = [
  'CLERK_SECRET_KEY',
  'CLERK_WEBHOOK_SIGNING_SECRET',
  'RESEND_API_KEY',
  'STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  'DATABASE_URL',
  'TOGGLE_SIGNING_SECRET',
  'TOGGLE_DEV_SESSION_SECRET',
  'CRON_SECRET',
  'POSTHOG_KEY',
  'DD_API_KEY',
];

const ASSIGNMENT = new RegExp(`\\b(${SECRET_NAMES.join('|')})["']?\\s*[:=]\\s*["'\`]([^"'\`\\s]{8,})["'\`]`, 'g');
const SHAPES = [
  ['Clerk/Stripe secret key', /\b[sr]k_(?:test|live)_[A-Za-z0-9]{24,}/g],
  ['Resend API key', /\bre_[A-Za-z0-9]{8,}_[A-Za-z0-9]{16,}/g],
  ['webhook signing secret', /\bwhsec_[A-Za-z0-9+/=]{24,}/g],
  ['Postgres URL with a password', /\bpostgres(?:ql)?:\/\/[^\s:@/"'`]+:[^\s@/"'`]{6,}@(?!127\.0\.0\.1|localhost)[^\s"'`]+/g],
];

const isPlaceholder = (value) =>
  /^(?:<|x{3,}|example|changeme|placeholder|undefined|null|process\.env)/i.test(value) || /\$\{|\.\.\.|…|<[^>]+>/.test(value);
const isTestFile = (file) => /[\\/](?:tests?|__tests__|fixtures)[\\/]|\.test\.[cm]?[jt]sx?$/.test(file);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

if (!process.argv.includes('--verify-only')) {
  const bin = path.join(APP_DIR, 'node_modules', '.bin', 'opennextjs-cloudflare');
  const fallbackBin = path.resolve(APP_DIR, '..', '..', 'node_modules', '.bin', 'opennextjs-cloudflare');
  const cmd = existsSync(bin) ? bin : fallbackBin;
  const res = spawnSync(cmd, ['build'], {
    cwd: APP_DIR,
    stdio: 'inherit',
    env: { ...process.env, CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', WRANGLER_SEND_METRICS: 'false' },
  });
  if (res.status !== 0) {
    console.error(`cf:build: opennextjs-cloudflare build failed with status ${res.status}`);
    process.exit(res.status ?? 1);
  }

  const prerendered = path.join(OUTPUT_DIR, 'cache');
  if (existsSync(prerendered)) {
    cpSync(prerendered, path.join(OUTPUT_DIR, 'assets', 'cdn-cgi', '_next_cache'), { recursive: true });
  }

  // Hashed build files never change, so browsers may keep them; a tab left
  // open across a deploy then still has the files its page asks for.
  writeFileSync(
    path.join(OUTPUT_DIR, 'assets', '_headers'),
    '/_next/static/*\n  Cache-Control: public, max-age=31536000, immutable\n',
  );

  for (const file of walk(OUTPUT_DIR)) {
    const base = path.basename(file);
    if (/^\.env(\..*)?$/.test(base) || /^\.dev\.vars/.test(base)) {
      rmSync(file);
    }
  }
  const envModule = path.join(OUTPUT_DIR, 'cloudflare', 'next-env.mjs');
  writeFileSync(envModule, EMPTY_ENV);
  console.log('cf:build: cleared .open-next/cloudflare/next-env.mjs');
}

const findings = [];
let files = 0;
for (const file of walk(OUTPUT_DIR)) {
  if (isTestFile(file)) continue;
  if (!/\.(?:m?js|cjs|json|html|txt|map|ts|css|vars|env|toml)$|[\\/]\.env/.test(file)) continue;
  if (statSync(file).size > 256 * 1024 * 1024) continue;
  files++;
  const text = readFileSync(file, 'utf8');
  const rel = path.relative(APP_DIR, file);
  for (const m of text.matchAll(ASSIGNMENT)) {
    if (!isPlaceholder(m[2])) findings.push(`${rel}: ${m[1]} is assigned a literal value`);
  }
  for (const [label, pat] of SHAPES) {
    for (const m of text.matchAll(pat)) {
      if (!isPlaceholder(m[0])) findings.push(`${rel}: contains ${label}`);
    }
  }
}

const envModule = path.join(OUTPUT_DIR, 'cloudflare', 'next-env.mjs');
if (existsSync(envModule) && readFileSync(envModule, 'utf8').trim() !== EMPTY_ENV.trim()) {
  findings.push('.open-next/cloudflare/next-env.mjs: env values present');
}

if (findings.length > 0) {
  console.error('cf:build: REFUSING build — credentials found in output:\n  ' + [...new Set(findings)].join('\n  '));
  process.exit(1);
}

console.log(`cf:build: scanned ${files} files in .open-next — clean.`);
