const ALLOWED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'content-encoding',
  'content-type',
  'user-agent',
] as const;

export function resolvePostHogUpstream(
  pathname: string,
  search: string,
  configuredHost?: string | null,
): string {
  const posthogHost = (configuredHost?.trim() || 'https://us.i.posthog.com').replace(/\/+$/, '');
  const assetsHost = posthogHost.includes('eu.')
    ? 'https://eu-assets.i.posthog.com'
    : 'https://us-assets.i.posthog.com';
  const subpath = pathname.slice('/ingest'.length) || '/';
  const useAssets = subpath.startsWith('/static/') || subpath.startsWith('/array/');
  return `${useAssets ? assetsHost : posthogHost}${subpath}${search}`;
}

export function buildPostHogProxyHeaders(incoming: Headers): Headers {
  const out = new Headers();
  for (const name of ALLOWED_REQUEST_HEADERS) {
    const val = incoming.get(name);
    if (val) out.set(name, val);
  }
  const clientIp = incoming.get('cf-connecting-ip') ?? incoming.get('x-forwarded-for');
  if (clientIp) out.set('x-forwarded-for', clientIp);
  out.set('x-forwarded-proto', 'https');
  return out;
}
