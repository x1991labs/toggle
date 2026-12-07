/**
 * Tell search engines that use IndexNow (Bing, Yandex, Seznam, Naver) about every page in the
 * live sitemap. Runs after a production deploy; a failure only logs, it never fails the deploy.
 *   node scripts/indexnow.mjs https://toggle.x1991labs.com
 *
 * The key is public by design: search engines check it at /<key>.txt on the same host.
 */
import { pathToFileURL } from 'node:url';

export const INDEXNOW_KEY = '303689c0cf2cbb38f0bbfff820c9a146';
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';

/** The <loc> values of a sitemap, on the site's own host only. */
export function sitemapUrls(xml, site) {
  const host = new URL(site).host;
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)]
    .map((m) => m[1].replaceAll('&amp;', '&'))
    .filter((u) => {
      try { return new URL(u).host === host; } catch { return false; }
    });
}

export function indexNowPayload(urls, site, key = INDEXNOW_KEY) {
  const origin = new URL(site).origin;
  return { host: new URL(site).host, key, keyLocation: `${origin}/${key}.txt`, urlList: urls.slice(0, 10_000) };
}

/** Returns a one-line result; never throws. */
export async function submitIndexNow(site, fetchImpl = fetch) {
  try {
    const origin = new URL(site).origin;
    const res = await fetchImpl(`${origin}/sitemap.xml`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return `skipped: sitemap returned ${res.status}`;
    const urls = sitemapUrls(await res.text(), site);
    if (urls.length === 0) return 'skipped: the sitemap has no URLs';
    const sent = await fetchImpl(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(indexNowPayload(urls, site)),
      signal: AbortSignal.timeout(15_000),
    });
    // 200 and 202 both mean accepted; 202 means the key is still being checked.
    return sent.ok ? `submitted ${urls.length} URLs (${sent.status})` : `failed: IndexNow returned ${sent.status}`;
  } catch (e) {
    return `failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const site = process.argv[2];
  if (!site) {
    console.error('indexnow: pass the site URL, e.g. https://toggle.x1991labs.com');
    process.exit(2);
  }
  console.log(`indexnow: ${await submitIndexNow(site)}`);
}
