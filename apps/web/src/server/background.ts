import { after } from 'next/server';
import { outsideTx, withRequestScope } from './db.ts';
import { describeError } from './http.ts';

/*
 * Work that should happen after the response is sent (webhook and Slack
 * deliveries). Inside a Next.js request this uses `after()`, which OpenNext
 * maps to the Worker's ctx.waitUntil. Each job gets its own request scope so
 * it opens (and on Workers, closes) its own database connection rather than
 * reusing the request's, which is closed by then, and it runs outside any
 * transaction the caller was in.
 *
 * Outside a request (tests, scripts) the job runs on the next tick and is
 * tracked so `drainBackgroundWork()` can wait for it.
 */

const pending = new Set<Promise<void>>();

export function runInBackground(label: string, task: () => Promise<void>): void {
  const job = () =>
    outsideTx(() => withRequestScope(task)).catch((err) => {
      console.error(`[toggle] background ${label} failed:`, describeError(err));
    });
  try {
    after(job);
    return;
  } catch {
    /* not inside a Next.js request */
  }
  const p: Promise<void> = new Promise<void>((resolve) => setTimeout(resolve, 0))
    .then(job)
    .finally(() => {
      pending.delete(p);
    });
  pending.add(p);
}

/** Waits until every job started outside a request has finished (tests). */
export async function drainBackgroundWork(): Promise<void> {
  while (pending.size > 0) {
    await Promise.all([...pending]);
  }
}
