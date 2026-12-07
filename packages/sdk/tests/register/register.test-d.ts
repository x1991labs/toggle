// Type-level checks for registering generated flag types once with `Register`.
// A separate tsconfig, because the augmentation applies to the whole program.
// Checked by `npm run typecheck`.
import type { EvaluationDetail } from '@x1991/toggle-engine';
import { createToggleClient } from '../../src/index.ts';
import { useFlag, useFlagDetail, useToggleClient } from '../../src/react.tsx';

interface ToggleFlags {
  'new-checkout': boolean;
  'max-items': number;
}

declare module '../../src/index.ts' {
  interface Register {
    flags: ToggleFlags;
  }
}

type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
function expectType<T extends true>(_value?: T): void {}

export function registeredClient() {
  const client = createToggleClient();
  const on = client.bool('new-checkout', false);
  expectType<Equal<typeof on, boolean>>();
  // @ts-expect-error unknown key once flags are registered
  client.bool('nope', false);
}

export function registeredHooks() {
  const on = useFlag('new-checkout', false);
  expectType<Equal<typeof on, boolean>>();
  const detail = useFlagDetail('max-items', 1);
  expectType<Equal<typeof detail, EvaluationDetail<number>>>();
  // @ts-expect-error unknown key
  useFlag('nope', false);
  // @ts-expect-error wrong default type
  useFlag('max-items', 'ten');
  useToggleClient().number('max-items', 2);
}
