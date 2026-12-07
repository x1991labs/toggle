/*
 * Next.js writes NEXT_PUBLIC_* values into the browser bundle when it builds, not when
 * the worker runs. The values live in wrangler.jsonc as Worker vars, which the browser
 * never sees, so the deploy hands the target environment's NEXT_PUBLIC_* vars to the
 * build. A value already set in the shell wins.
 */

/**
 * @param {Record<string, unknown>} vars the target environment's `vars` from wrangler.jsonc
 * @param {Record<string, string | undefined>} env the environment the build would otherwise get
 * @returns {Record<string, string>} the NEXT_PUBLIC_* values to add
 */
export function publicBuildVars(vars, env) {
  const out = {};
  for (const [name, value] of Object.entries(vars ?? {})) {
    if (!name.startsWith('NEXT_PUBLIC_') || typeof value !== 'string') continue;
    if (env[name] !== undefined && env[name] !== '') continue;
    out[name] = value;
  }
  return out;
}
