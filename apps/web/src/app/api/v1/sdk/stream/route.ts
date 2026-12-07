import { authenticateSdkRequest, corsPreflight, getPublishedRuleset, route } from '../shared.ts';

export const GET = route(
  async (req) => {
    const sdk = await authenticateSdkRequest(req);
    const initial = await getPublishedRuleset(sdk.environmentId, sdk.kind);
    const encoder = new TextEncoder();

    // Each event carries the same Ed25519 signature the ruleset endpoint sends as a header.
    const eventFor = (snapshot: typeof initial) =>
      `event: ruleset\ndata: ${JSON.stringify({
        version: snapshot.version,
        ruleset: snapshot.ruleset,
        signature: snapshot.signature,
        keyId: snapshot.keyId,
      })}\n\n`;

    let lastVersion = initial.version;
    let closed = false;

    const stream = new ReadableStream({
      start(controller) {
        // The stream ends after 25 s by design; `retry` tells clients to reconnect after 1 s.
        controller.enqueue(encoder.encode('retry: 1000\n\n'));
        controller.enqueue(encoder.encode(eventFor(initial)));

        const poll = setInterval(async () => {
          if (closed) return;
          try {
            const latest = await getPublishedRuleset(sdk.environmentId, sdk.kind);
            if (latest.version !== lastVersion) {
              lastVersion = latest.version;
              controller.enqueue(encoder.encode(eventFor(latest)));
            } else {
              controller.enqueue(encoder.encode(': keepalive\n\n'));
            }
          } catch {
            /* keep stream open on transient read errors */
          }
        }, 5_000);

        const maxDuration = setTimeout(() => {
          closed = true;
          clearInterval(poll);
          controller.close();
        }, 25_000);

        req.signal.addEventListener('abort', () => {
          closed = true;
          clearInterval(poll);
          clearTimeout(maxDuration);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        });
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
      },
    });
  },
  { csrf: false, cors: true },
);

export const OPTIONS = corsPreflight;
