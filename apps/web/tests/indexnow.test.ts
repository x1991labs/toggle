import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script without type declarations
import { INDEXNOW_ENDPOINT, INDEXNOW_KEY, indexNowPayload, sitemapUrls, submitIndexNow } from '../scripts/indexnow.mjs';
import { GET as keyFile } from '../src/app/303689c0cf2cbb38f0bbfff820c9a146.txt/route';

const SITE = 'https://toggle.x1991labs.com';
const XML = `<?xml version="1.0"?><urlset>
  <url><loc>https://toggle.x1991labs.com</loc></url>
  <url><loc> https://toggle.x1991labs.com/compare/posthog </loc></url>
  <url><loc>https://elsewhere.example/page</loc></url>
</urlset>`;

describe('IndexNow', () => {
  it('serves the key at /<key>.txt', async () => {
    const res = keyFile();
    expect(await res.text()).toBe(INDEXNOW_KEY);
    expect(INDEXNOW_KEY).toMatch(/^[a-f0-9]{32}$/);
  });

  it('reads only the site’s own URLs from the sitemap', () => {
    expect(sitemapUrls(XML, SITE)).toEqual([SITE, `${SITE}/compare/posthog`]);
  });

  it('builds the payload with the key location on the same host', () => {
    expect(indexNowPayload([SITE], SITE)).toEqual({
      host: 'toggle.x1991labs.com',
      key: INDEXNOW_KEY,
      keyLocation: `${SITE}/${INDEXNOW_KEY}.txt`,
      urlList: [SITE],
    });
  });

  it('posts the sitemap URLs and reports the result', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fake = async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return url.endsWith('/sitemap.xml') ? new Response(XML) : new Response(null, { status: 202 });
    };
    expect(await submitIndexNow(SITE, fake)).toBe('submitted 2 URLs (202)');
    expect(calls[1]?.url).toBe(INDEXNOW_ENDPOINT);
    expect(JSON.parse(String(calls[1]?.init?.body)).urlList).toHaveLength(2);
  });

  it('never throws when something fails', async () => {
    expect(await submitIndexNow(SITE, async () => { throw new Error('offline'); })).toBe('failed: offline');
    expect(await submitIndexNow(SITE, async () => new Response('', { status: 503 }))).toBe('skipped: sitemap returned 503');
  });
});
