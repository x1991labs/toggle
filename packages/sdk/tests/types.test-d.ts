// Type-level checks. Not run by vitest (no `.test.ts` suffix); checked by
// `tsc -p tsconfig.json --noEmit`, which includes the tests folder.
import { createElement } from 'react';
import type { EvaluationDetail, JsonValue } from '@x1991/toggle-engine';
import { createToggleClient, type ReadyResult, type ToggleClient } from '../src/client.ts';
import { ToggleOpenFeatureProvider } from '../src/openfeature.ts';
import { ToggleProvider, useFlag, useFlagDetail } from '../src/react.tsx';
import { createTestClient } from '../src/testing.ts';

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
function expectType<T extends true>(_value?: T): void {}

declare const client: ToggleClient;

export function clientTypes() {
  expectType<Equal<ReturnType<typeof client.bool>, boolean>>();

  const evalBool = client.evaluate('f', false);
  expectType<Equal<typeof evalBool, EvaluationDetail<boolean>>>();
  const evalString = client.evaluate('f', 'a');
  expectType<Equal<typeof evalString, EvaluationDetail<string>>>();
  const evalNumber = client.evaluate('f', 1);
  expectType<Equal<typeof evalNumber, EvaluationDetail<number>>>();
  const evalObject = client.evaluate('f', { a: 1 });
  expectType<Equal<typeof evalObject, EvaluationDetail<{ a: number }>>>();
  const evalExplicit = client.evaluate<'a' | 'b'>('f', 'a');
  expectType<Equal<typeof evalExplicit, EvaluationDetail<'a' | 'b'>>>();

  const jsonBool = client.json('f', true);
  expectType<Equal<typeof jsonBool, boolean>>();

  const all = client.allFlags(undefined, { recordExposure: false });
  expectType<Equal<typeof all, Record<string, EvaluationDetail<JsonValue>>>>();
}

export async function readyTypes() {
  const result = await client.ready();
  expectType<Equal<typeof result, ReadyResult>>();
  expectType<Equal<typeof result.status, 'ready' | 'timeout' | 'error'>>();
  const waited = await client.waitForInitialization();
  expectType<Equal<typeof waited, void>>();
}

export function hookTypes() {
  const flag = useFlag('f', false);
  expectType<Equal<typeof flag, boolean>>();
  const text = useFlag('f', 'Continue');
  expectType<Equal<typeof text, string>>();
  const limit = useFlag('f', 60);
  expectType<Equal<typeof limit, number>>();
  const literal = useFlag<'a' | 'b'>('f', 'a');
  expectType<Equal<typeof literal, 'a' | 'b'>>();

  const detail = useFlagDetail('f', true);
  expectType<Equal<typeof detail, EvaluationDetail<boolean>>>();
  const detailString = useFlagDetail('f', 'x');
  expectType<Equal<typeof detailString.value, string>>();
}

// ---------------------------------------------------------------------------
// Typed flags: `createToggleClient<ToggleFlags>()`, in the shape `toggle types` generates.
// ---------------------------------------------------------------------------

export interface ToggleFlags {
  'new-checkout': boolean;
  'button-copy': string;
  'max-items': number;
  plan: 'free' | 'pro';
  layout: { dense: boolean; columns: number };
}

declare const typed: ToggleClient<ToggleFlags>;

export function typedClientTypes() {
  const on = typed.bool('new-checkout', false);
  expectType<Equal<typeof on, boolean>>();
  const copy = typed.string('button-copy', 'Continue');
  expectType<Equal<typeof copy, string>>();
  const plan = typed.string('plan', 'free');
  expectType<Equal<typeof plan, 'free' | 'pro'>>();
  const max = typed.number('max-items', 10);
  expectType<Equal<typeof max, number>>();
  const layout = typed.json('layout', { dense: false, columns: 2 });
  expectType<Equal<typeof layout, { dense: boolean; columns: number }>>();
  const detail = typed.evaluate('max-items', 1);
  expectType<Equal<typeof detail, EvaluationDetail<number>>>();

  // @ts-expect-error unknown flag key
  typed.bool('no-such-flag', false);
  // @ts-expect-error a string flag is not a boolean flag
  typed.bool('button-copy', false);
  // @ts-expect-error default value has the wrong type
  typed.number('max-items', 'ten');
  // @ts-expect-error not one of the variations
  typed.string('plan', 'enterprise');
  // @ts-expect-error json default must match the declared shape
  typed.json('layout', { dense: 'yes' });
}

export function typedClientsWorkEverywhere() {
  const client = createToggleClient<ToggleFlags>({ bootstrap: null });
  expectType<Equal<typeof client, ToggleClient<ToggleFlags>>>();
  // Typed and test clients fit the provider and the OpenFeature provider.
  void createElement(ToggleProvider, { client, children: null });
  void new ToggleOpenFeatureProvider(client);
  const test = createTestClient<ToggleFlags>({ flags: { 'new-checkout': true } });
  test.setFlag('max-items', 3);
  // @ts-expect-error wrong value type for setFlag
  test.setFlag('max-items', 'three');
  void createElement(ToggleProvider, { client: test, children: null });
  // Untyped test clients accept any key.
  createTestClient({ flags: { anything: 1 } }).bool('whatever', false);
}

export function eventTypes() {
  const off = client.on('change', (event) => {
    expectType<Equal<typeof event.flagKeys, string[]>>();
  });
  expectType<Equal<typeof off, () => void>>();
  client.on('error', (error) => {
    expectType<Equal<typeof error, Error>>();
  });
  client.onFlagChange('f', (event) => {
    expectType<Equal<typeof event.flagKey, string>>();
  });
}
