// IndexNow key file: search engines fetch it to confirm submissions from scripts/indexnow.mjs come from this site.
export const dynamic = 'force-static';

export function GET() {
  return new Response('303689c0cf2cbb38f0bbfff820c9a146', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
}
