import { ApiClient, defaultConfigPath, loadConfig, resolveSettings, Toggle, VERSION, type EnvVars } from '@x1991/toggle-cli';

/** Builds a Toggle client from TOGGLE_TOKEN / TOGGLE_BASE_URL / TOGGLE_ORG / TOGGLE_PROJECT or the CLI's saved login. */
export async function toggleFromEnvironment(env: EnvVars = process.env): Promise<Toggle> {
  const stored = await loadConfig(defaultConfigPath(env));
  const settings = resolveSettings({}, env, stored);
  const api = new ApiClient({
    baseUrl: settings.baseUrl,
    token: settings.token,
    userAgent: `toggle-mcp/${VERSION} node/${process.versions.node}`,
  });
  return new Toggle({ api, org: settings.org, project: settings.project });
}
