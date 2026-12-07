import {
  inferValueType,
  type CompiledFlag,
  type EvaluationContext,
  type EvaluationDetail,
  type JsonValue,
  type RulesetV1,
} from '@x1991/toggle-engine';
import {
  createToggleClient,
  type FlagShape,
  type FlagValues,
  type RegisteredFlags,
  type ToggleClient,
  type ToggleClientCore,
  type UntypedFlagEvaluators,
} from './client.ts';

/** Fields of an evaluation detail a test can pin (for code that reads reasons or variations). */
export type TestFlagDetail = Partial<Pick<EvaluationDetail, 'variation' | 'reason' | 'ruleId' | 'bucket' | 'errorCode'>>;

export interface TestClientOptions<F> {
  /** Flag values served to every context. */
  flags?: Partial<NoInfer<F>>;
  /** Optional detail overrides per flag, e.g. `{ checkout: { reason: 'RULE_MATCH', ruleId: 'beta' } }`. */
  details?: Partial<Record<keyof NoInfer<F> & string, TestFlagDetail>>;
  /** Default evaluation context. */
  context?: EvaluationContext;
}

export interface TestClientControls<F> {
  /** Changes one flag's value (and optionally its detail) and notifies hooks and `change` listeners. */
  setFlag<K extends keyof F & string>(flagKey: K, value: F[K], detail?: TestFlagDetail): void;
  /** Replaces several flags at once. */
  setFlags(flags: Partial<F>): void;
  /** Removes a flag, so it evaluates to the caller's default with `FLAG_NOT_FOUND`. */
  removeFlag(flagKey: keyof F & string): void;
}

/** A client for unit tests: same API as a real one, synchronous, no network or telemetry. */
export type TestToggleClient<F extends FlagShape<F> = RegisteredFlags> = ToggleClient<F> & TestClientControls<F>;

function defaultVariation(value: JsonValue): string {
  return typeof value === 'boolean' ? (value ? 'on' : 'off') : 'value';
}

function testFlag(key: string, value: JsonValue, version: number, variation?: string | null): CompiledFlag {
  const variationKey = variation ?? defaultVariation(value);
  return {
    key,
    valueType: inferValueType(value),
    enabled: true,
    offVariation: variationKey,
    defaultServe: { kind: 'variation', variation: variationKey },
    variations: [{ key: variationKey, value }],
    targets: {},
    rules: [],
    prerequisites: [],
    salt: `test-${key}`,
    version,
    clientSideAvailable: true,
  };
}

/**
 * Creates a synchronous client that serves fixed values, for unit tests:
 *
 * ```ts
 * const client = createTestClient({ flags: { 'new-checkout': true } });
 * client.bool('new-checkout', false); // true
 * client.setFlag('new-checkout', false);
 * ```
 *
 * Works anywhere a client does, including `<ToggleProvider client={client}>`.
 * It is ready immediately, never touches the network and sends no telemetry.
 */
export function createTestClient<F extends FlagShape<F> = RegisteredFlags>(
  options: TestClientOptions<F> = {},
): TestToggleClient<F> {
  const values = new Map<string, JsonValue>(Object.entries((options.flags ?? {}) as Record<string, JsonValue>));
  const details = new Map<string, TestFlagDetail>(
    Object.entries((options.details ?? {}) as Record<string, TestFlagDetail>),
  );
  let version = 1;
  // Per-flag versions, so `change` events name only the flags a test changed.
  const flagVersions = new Map<string, number>();
  const touch = (key: string) => flagVersions.set(key, (flagVersions.get(key) ?? 0) + 1);
  for (const key of values.keys()) touch(key);

  const build = (): RulesetV1 => {
    const flags: Record<string, CompiledFlag> = {};
    for (const [key, value] of values) {
      flags[key] = testFlag(key, value, flagVersions.get(key) ?? 1, details.get(key)?.variation);
    }
    return {
      schema: 'toggle.ruleset/v1',
      projectKey: 'test',
      environmentKey: 'test',
      version,
      generatedAt: new Date(0).toISOString(),
      flags,
      segments: {},
    };
  };

  const inner = createToggleClient<FlagValues>({
    bootstrap: build(),
    offline: true,
    telemetry: false,
    ...(options.context ? { context: options.context } : {}),
  });

  const publish = () => {
    version += 1;
    inner.applyBootstrap(build());
  };

  const withDetail = <T extends JsonValue>(detail: EvaluationDetail<T>): EvaluationDetail<T> => {
    const pinned = details.get(detail.key);
    // Only override found flags whose type matched: a wrong default still behaves like production.
    if (!pinned || detail.variation === null) return detail;
    const { variation: _variation, ...rest } = pinned;
    return { ...detail, ...rest };
  };

  const evaluate = <T extends JsonValue>(flagKey: string, defaultValue: T, context?: EvaluationContext) =>
    withDetail(inner.evaluate<T>(flagKey, defaultValue, context));

  const client: ToggleClientCore & UntypedFlagEvaluators & TestClientControls<FlagValues> = {
    ...inner,
    evaluate,
    bool: (flagKey: string, defaultValue: boolean, context?: EvaluationContext) =>
      evaluate(flagKey, defaultValue, context).value,
    string: (flagKey: string, defaultValue: string, context?: EvaluationContext) =>
      evaluate(flagKey, defaultValue, context).value,
    number: (flagKey: string, defaultValue: number, context?: EvaluationContext) =>
      evaluate(flagKey, defaultValue, context).value,
    json: <T extends JsonValue>(flagKey: string, defaultValue: T, context?: EvaluationContext): T =>
      evaluate<T>(flagKey, defaultValue, context).value,
    allFlags: (context, allOptions) => {
      const all = inner.allFlags(context, allOptions);
      for (const key of Object.keys(all)) all[key] = withDetail(all[key]!);
      return all;
    },
    setFlag: (flagKey, value, detail) => {
      values.set(flagKey, value);
      if (detail) details.set(flagKey, detail);
      touch(flagKey);
      publish();
    },
    setFlags: (flags) => {
      for (const [key, value] of Object.entries(flags)) {
        if (value === undefined) continue;
        values.set(key, value);
        touch(key);
      }
      publish();
    },
    removeFlag: (flagKey) => {
      values.delete(flagKey);
      details.delete(flagKey);
      flagVersions.delete(flagKey);
      publish();
    },
  };
  return client as unknown as TestToggleClient<F>;
}
