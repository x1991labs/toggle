import type { EvaluationContext, EvaluationDetail, JsonValue, RulesetV1 } from '@x1991/toggle-engine';
import type { AnyToggleClient } from './client.ts';

export type OpenFeatureEvaluationContext = {
  targetingKey?: string;
  [key: string]: unknown;
};

/** OpenFeature resolution reasons used by this provider. */
export type OpenFeatureReason = 'STATIC' | 'DEFAULT' | 'TARGETING_MATCH' | 'SPLIT' | 'DISABLED' | 'ERROR' | 'UNKNOWN';

/** OpenFeature error codes used by this provider. */
export type OpenFeatureErrorCode = 'PROVIDER_NOT_READY' | 'FLAG_NOT_FOUND' | 'TYPE_MISMATCH' | 'GENERAL';

export interface OpenFeatureResolutionDetails<T> {
  value: T;
  variant?: string;
  reason?: string;
  /**
   * One of {@link OpenFeatureErrorCode}. Typed loosely because OpenFeature SDKs declare error
   * codes as a TypeScript enum, which a plain string type can never be assigned to.
   */
  // biome-ignore lint/suspicious/noExplicitAny: must fit OpenFeature's ErrorCode enum without importing it
  errorCode?: any;
  errorMessage?: string;
  flagMetadata?: Record<string, string | number | boolean>;
}

/** Event name OpenFeature uses for configuration changes. */
export const PROVIDER_CONFIGURATION_CHANGED = 'PROVIDER_CONFIGURATION_CHANGED';

export interface ProviderEventDetails {
  flagsChanged?: string[];
  message?: string;
}

type ProviderEventHandler<D = ProviderEventDetails> = (details?: D) => unknown;

/**
 * Minimal event emitter with the shape OpenFeature SDKs read from `provider.events`
 * (`addHandler` / `removeHandler`). Avoids a hard dependency on `@openfeature/*`.
 * Handlers are generic over their details type so OpenFeature's own `EventHandler`
 * type fits; this emitter always calls them with a {@link ProviderEventDetails}.
 */
export class ToggleProviderEvents {
  private readonly handlers = new Map<string, Set<ProviderEventHandler<never>>>();

  addHandler<D = ProviderEventDetails>(eventType: string, handler: ProviderEventHandler<D>): void {
    let set = this.handlers.get(eventType);
    if (!set) {
      set = new Set();
      this.handlers.set(eventType, set);
    }
    set.add(handler as ProviderEventHandler<never>);
  }

  removeHandler<D = ProviderEventDetails>(eventType: string, handler: ProviderEventHandler<D>): void {
    this.handlers.get(eventType)?.delete(handler as ProviderEventHandler<never>);
  }

  removeAllHandlers(eventType?: string): void {
    if (eventType) this.handlers.delete(eventType);
    else this.handlers.clear();
  }

  getHandlers<D = ProviderEventDetails>(eventType: string): ProviderEventHandler<D>[] {
    return Array.from(this.handlers.get(eventType) ?? []) as ProviderEventHandler<D>[];
  }

  setLogger(): this {
    return this;
  }

  emit(eventType: string, details?: ProviderEventDetails): void {
    for (const handler of this.getHandlers(eventType)) {
      try {
        void Promise.resolve(handler(details)).catch(() => undefined);
      } catch {
        /* isolate handler errors */
      }
    }
  }
}

const ERROR_CODE_MAP: Record<string, OpenFeatureErrorCode> = {
  RULESET_NOT_READY: 'PROVIDER_NOT_READY',
  FLAG_NOT_FOUND: 'FLAG_NOT_FOUND',
  TYPE_MISMATCH: 'TYPE_MISMATCH',
};

function mapContext(ctx?: OpenFeatureEvaluationContext): EvaluationContext {
  if (!ctx) return { key: 'anonymous' };
  const { targetingKey, kind, ...rest } = ctx;
  const key =
    typeof targetingKey === 'string' && targetingKey.length > 0
      ? targetingKey
      : typeof rest.key === 'string' && rest.key.length > 0
        ? rest.key
        : 'anonymous';
  return {
    key,
    ...(typeof kind === 'string' ? { kind } : {}),
    attributes: rest as Record<string, JsonValue>,
  };
}

function mapReason(detail: EvaluationDetail<JsonValue>, ruleset: RulesetV1 | null): OpenFeatureReason {
  switch (detail.reason) {
    case 'OFF':
    case 'PREREQUISITE_FAILED':
      return 'DISABLED';
    case 'TARGET_MATCH':
      return 'TARGETING_MATCH';
    case 'RULE_MATCH':
      return detail.bucket !== undefined ? 'SPLIT' : 'TARGETING_MATCH';
    case 'FALLTHROUGH': {
      if (detail.bucket !== undefined) return 'SPLIT';
      // Outside a rollout it could not bucket: the flag's off variation, as a default.
      if (detail.errorCode === 'BUCKET_BY_MISSING') return 'DEFAULT';
      // A fixed variation: STATIC when the flag has no targeting at all,
      // DEFAULT when targeting exists but nothing matched.
      const flag = ruleset?.flags[detail.key];
      const hasTargeting =
        !!flag && (flag.rules.length > 0 || Object.values(flag.targets).some((keys) => keys.length > 0));
      return hasTargeting ? 'DEFAULT' : 'STATIC';
    }
    case 'FLAG_NOT_FOUND':
    case 'TYPE_MISMATCH':
    case 'ERROR':
      return 'ERROR';
    default:
      return 'UNKNOWN';
  }
}

/** Error codes that describe a served value rather than a failure. */
const INFORMATIONAL_CODES = new Set(['BUCKET_BY_MISSING']);

function isErrorDetail(detail: EvaluationDetail<JsonValue>): boolean {
  return (
    detail.reason === 'FLAG_NOT_FOUND' ||
    detail.reason === 'TYPE_MISMATCH' ||
    detail.reason === 'ERROR' ||
    (detail.errorCode !== undefined && !INFORMATIONAL_CODES.has(detail.errorCode))
  );
}

/**
 * OpenFeature provider wrapping a ToggleClient, for `@openfeature/server-sdk`.
 * It is server-only (`runsOn: 'server'`); in the browser use the React hooks.
 */
export class ToggleOpenFeatureProvider {
  readonly metadata = { name: 'toggle-openfeature-provider' } as const;
  readonly runsOn = 'server' as const;
  readonly events = new ToggleProviderEvents();
  private readonly client: AnyToggleClient;
  private unsubscribe: (() => void) | null = null;

  constructor(client: AnyToggleClient) {
    this.client = client;
  }

  /** Throws if the client cannot load a ruleset (bad key, network failure, timeout). */
  async initialize(): Promise<void> {
    await this.client.waitForInitialization();
    if (!this.unsubscribe) {
      this.unsubscribe = this.client.on('change', ({ flagKeys, cause }) => {
        if (cause !== 'ruleset') return; // OpenFeature passes context per evaluation
        this.events.emit(PROVIDER_CONFIGURATION_CHANGED, {
          flagsChanged: flagKeys,
          message: `Toggle ruleset updated to version ${this.client.getRuleset()?.version ?? 0}`,
        });
      });
    }
  }

  async onClose(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    await this.client.close();
  }

  private resolve<T extends JsonValue>(
    flagKey: string,
    defaultValue: T,
    context?: OpenFeatureEvaluationContext,
  ): OpenFeatureResolutionDetails<T> {
    const detail = this.client.evaluate<JsonValue>(flagKey, defaultValue, mapContext(context));
    const ruleset = this.client.getRuleset();
    const flagMetadata = { flagVersion: detail.flagVersion, toggleReason: detail.reason };

    if (isErrorDetail(detail)) {
      const code = detail.errorCode ?? detail.reason;
      const errorCode: OpenFeatureErrorCode = ERROR_CODE_MAP[code] ?? 'GENERAL';
      return {
        value: defaultValue,
        reason: 'ERROR',
        errorCode,
        errorMessage: code,
        flagMetadata,
      };
    }
    return {
      value: detail.value as T,
      ...(detail.variation ? { variant: detail.variation } : {}),
      reason: mapReason(detail, ruleset),
      flagMetadata,
    };
  }

  async resolveBooleanEvaluation(
    flagKey: string,
    defaultValue: boolean,
    context?: OpenFeatureEvaluationContext,
  ): Promise<OpenFeatureResolutionDetails<boolean>> {
    return this.resolve(flagKey, defaultValue, context);
  }

  async resolveStringEvaluation(
    flagKey: string,
    defaultValue: string,
    context?: OpenFeatureEvaluationContext,
  ): Promise<OpenFeatureResolutionDetails<string>> {
    return this.resolve(flagKey, defaultValue, context);
  }

  async resolveNumberEvaluation(
    flagKey: string,
    defaultValue: number,
    context?: OpenFeatureEvaluationContext,
  ): Promise<OpenFeatureResolutionDetails<number>> {
    return this.resolve(flagKey, defaultValue, context);
  }

  async resolveObjectEvaluation<T extends JsonValue>(
    flagKey: string,
    defaultValue: T,
    context?: OpenFeatureEvaluationContext,
  ): Promise<OpenFeatureResolutionDetails<T>> {
    return this.resolve(flagKey, defaultValue, context);
  }
}
