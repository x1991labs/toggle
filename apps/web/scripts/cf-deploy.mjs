/*
 * Build and deploy the web app to one Cloudflare environment:
 *   node scripts/cf-deploy.mjs production
 * Extra arguments go to wrangler, e.g. `-- --dry-run` to build without uploading.
 *
 * `wrangler deploy` hands an OpenNext project to `opennextjs-cloudflare
 * deploy`, which starts a local platform proxy to fill the remote cache.
 * That proxy refuses to start without a local connection string for the
 * HYPERDRIVE binding, even though deploying never connects to it. The
 * deployed worker keeps using the real Hyperdrive config from wrangler.jsonc;
 * the placeholder below only satisfies the local check.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { unstable_readConfig } from 'wrangler';
import { submitIndexNow } from './indexnow.mjs';
import { publicBuildVars } from './public-build-vars.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENVIRONMENTS = ['production', 'staging'];
const [target, ...wranglerArgs] = process.argv.slice(2);

if (!ENVIRONMENTS.includes(target)) {
  console.error(`cf:deploy: pass one of ${ENVIRONMENTS.join(', ')}`);
  process.exit(2);
}

const HYPERDRIVE_VAR = 'CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE';
// NEXT_PUBLIC_* values must exist at build time to reach the browser (see public-build-vars.mjs).
const targetVars = unstable_readConfig({ config: path.join(APP_DIR, 'wrangler.jsonc'), env: target }).vars;
const publicVars = publicBuildVars(targetVars, process.env);
const env = {
  ...process.env,
  ...publicVars,
  [HYPERDRIVE_VAR]: process.env[HYPERDRIVE_VAR] ?? 'postgres://deploy:deploy@127.0.0.1:5432/unused',
  WRANGLER_SEND_METRICS: 'false',
};

function run(label, cmd, args) {
  console.log(`cf:deploy: ${label}`);
  const res = spawnSync(cmd, args, { cwd: APP_DIR, stdio: 'inherit', env });
  if (res.status !== 0) {
    console.error(`cf:deploy: ${label} failed with status ${res.status}`);
    process.exit(res.status ?? 1);
  }
}

console.log(`cf:deploy: public build values from wrangler.jsonc (${target}): ${Object.keys(publicVars).join(', ') || 'none'}`);
// Build the engine and SDK first: the web app imports their compiled output.
run('building packages', 'npm', ['--prefix', path.resolve(APP_DIR, '..', '..'), 'run', 'build:packages']);
run('building the worker', process.execPath, [path.join(APP_DIR, 'scripts', 'cf-build.mjs')]);
run(`deploying to ${target}`, 'npx', ['wrangler', 'deploy', '--env', target, ...wranglerArgs]);

// Tell IndexNow search engines about the pages. Production only, never on a dry run; a failure only logs.
if (target === 'production' && !wranglerArgs.includes('--dry-run') && typeof targetVars.TOGGLE_APP_URL === 'string') {
  console.log(`cf:deploy: indexnow: ${await submitIndexNow(targetVars.TOGGLE_APP_URL)}`);
}
