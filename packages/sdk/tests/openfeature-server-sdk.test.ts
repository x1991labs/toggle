import { OpenFeature, type Provider } from '@openfeature/server-sdk';
import { describe, expect, it } from 'vitest';
import { createToggleClient } from '../src/client.ts';
import { ToggleOpenFeatureProvider } from '../src/openfeature.ts';
import { makeRuleset } from './helpers.ts';

describe('ToggleOpenFeatureProvider with @openfeature/server-sdk', () => {
  it('fits the Provider type and serves flags through an OpenFeature client', async () => {
    // A compile-time check as much as a runtime one: `npm run typecheck` fails if the
    // provider stops matching OpenFeature's Provider interface.
    const provider: Provider = new ToggleOpenFeatureProvider(
      createToggleClient({ bootstrap: makeRuleset(3, true), telemetry: false }),
    );
    await OpenFeature.setProviderAndWait('toggle-test', provider);
    const client = OpenFeature.getClient('toggle-test');

    expect(await client.getBooleanValue('new-nav', false, { targetingKey: 'u1' })).toBe(true);
    const missing = await client.getBooleanDetails('missing-flag', false, { targetingKey: 'u1' });
    expect(missing).toMatchObject({ value: false, reason: 'ERROR', errorCode: 'FLAG_NOT_FOUND' });
    await OpenFeature.clearProviders();
  });
});
