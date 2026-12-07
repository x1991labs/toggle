import { config } from '../../env.ts';
import { takeAnalyticsSlot } from '../database/index.ts';

export async function trackEvent(
  event: string,
  distinctId: string,
  properties: Record<string, string | number | boolean> = {},
): Promise<void> {
  if (!takeAnalyticsSlot(20)) return;
  const key = config.posthogKey;
  if (!key) return;
  try {
    await fetch(`${config.posthogHost}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: key,
        event,
        distinct_id: distinctId,
        properties: { product: 'toggle', ...properties },
      }),
    });
  } catch {
    /* analytics never blocks product paths */
  }
}
