import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { createToggleClient, type TelemetryFlushBatch } from '../src/client.ts';
import { ToggleProvider, useAllFlags, useFlag } from '../src/react.tsx';
import { boolFlag, makeRuleset } from './helpers.ts';

const targeted = () =>
  makeRuleset(1, true, {
    beta: boolFlag('beta', {
      defaultServe: { kind: 'variation', variation: 'off' },
      targets: { on: ['u-target'] },
    }),
  });

function Beta() {
  const on = useFlag('beta', false);
  return <span>{on ? 'beta-on' : 'beta-off'}</span>;
}

describe('ToggleProvider', () => {
  it('evaluates with the provider context on the first render (renderToString)', () => {
    const client = createToggleClient({ bootstrap: targeted(), telemetry: false });
    const html = renderToString(
      <ToggleProvider client={client} context={{ key: 'u-target' }}>
        <Beta />
      </ToggleProvider>,
    );
    expect(html).toContain('beta-on');
  });

  it('gives each provider its own context when they share a client', () => {
    const client = createToggleClient({ bootstrap: targeted(), telemetry: false });
    const html = renderToString(
      <>
        <ToggleProvider client={client} context={{ key: 'u-target' }}>
          <Beta />
        </ToggleProvider>
        <ToggleProvider client={client} context={{ key: 'someone-else' }}>
          <Beta />
        </ToggleProvider>
      </>,
    );
    expect(html).toMatch(/beta-on.*beta-off/);
  });

  it('applies a bootstrap prop before the first render', () => {
    const client = createToggleClient({ telemetry: false });
    const html = renderToString(
      <ToggleProvider client={client} context={{ key: 'u-target' }} bootstrap={targeted()}>
        <Beta />
      </ToggleProvider>,
    );
    expect(html).toContain('beta-on');
    expect(client.getRuleset()?.version).toBe(1);
  });

  it('useAllFlags does not count exposures', async () => {
    const sent: TelemetryFlushBatch[] = [];
    const client = createToggleClient({
      sdkKey: 'tgl_cli_react',
      baseUrl: 'https://toggle.local',
      bootstrap: targeted(),
      refreshIntervalMs: 0,
      telemetryFlushIntervalMs: 0,
      fetch: async (input, init) => {
        if (String(input).endsWith('/telemetry')) sent.push(JSON.parse(String(init?.body)) as TelemetryFlushBatch);
        return new Response(null, { status: 304 });
      },
    });
    function All() {
      const all = useAllFlags();
      return <span>{Object.keys(all).length}</span>;
    }
    renderToString(
      <ToggleProvider client={client} context={{ key: 'u1' }}>
        <All />
      </ToggleProvider>,
    );
    await client.flushTelemetry();
    expect(sent).toHaveLength(0);
    await client.close();
  });
});
