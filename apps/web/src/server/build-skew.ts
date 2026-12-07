/*
 * Every deploy replaces the hashed files under /_next/static, so a page built
 * by an earlier deploy points at scripts and styles that no longer exist.
 *
 * OpenNext sends prerendered pages with `s-maxage=31536000,
 * stale-while-revalidate=2592000` and no `max-age`. That is meant for a shared
 * cache, but browsers (Safari in particular) keep and reuse the page, then ask
 * for the old files and get 404s. The server-side cache is OpenNext's own and
 * does not read this header, so browsers can be told to revalidate every time.
 */
const BROWSER_PAGE_CACHE = 'public, max-age=0, must-revalidate';

export function withBrowserSafeCaching(pathname: string, response: Response): Response {
  if (pathname.startsWith('/_next/static/')) return response;
  const type = response.headers.get('content-type') ?? '';
  if (!type.startsWith('text/html') && !type.startsWith('text/x-component')) return response;
  const cacheControl = response.headers.get('cache-control') ?? '';
  if (!/s-maxage|stale-while-revalidate/i.test(cacheControl)) return response;

  const headers = new Headers(response.headers);
  headers.set('cache-control', BROWSER_PAGE_CACHE);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/*
 * A tab left open across a deploy can still ask for files that are gone.
 * When a script or stylesheet from /_next/static fails to load, reload the
 * page once to pick up the current build. The timestamp guard stops a reload
 * loop if the file is missing for some other reason.
 */
export const staleBuildRecoveryScript = `(function(){try{var k='toggle:stale-build-reload';window.addEventListener('error',function(e){var t=e&&e.target;if(!t||(t.tagName!=='SCRIPT'&&t.tagName!=='LINK'))return;var u=t.src||t.href||'';if(u.indexOf('/_next/static/')===-1)return;var last=Number(sessionStorage.getItem(k)||0);if(Date.now()-last<30000)return;sessionStorage.setItem(k,String(Date.now()));location.reload();},true);}catch(_){}})();`;
