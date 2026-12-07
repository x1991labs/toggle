'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import type { EvaluationContext, EvaluationDetail, JsonValue, RulesetV1 } from '@x1991/toggle-engine';
import type {
  AnyToggleClient,
  FlagShape,
  IsTypedFlags,
  RegisteredFlags,
  ToggleClient,
  ToggleClientCore,
} from './client.ts';

/** Any client, typed or untyped. Hooks only use its runtime API. */
export type ProviderClient = ToggleClientCore & { evaluate: (...args: never[]) => unknown };

interface ToggleReactContextValue {
  client: AnyToggleClient;
  /** Context from the nearest provider; hooks use it directly, so it applies on the first render. */
  context: EvaluationContext | undefined;
}

const ToggleContext = createContext<ToggleReactContextValue | null>(null);

export interface ToggleProviderProps {
  /** A client from `createToggleClient` (typed or not) or `createTestClient`. */
  client: ProviderClient;
  /** Evaluation context for hooks below this provider. Used during the first render and on the server. */
  context?: EvaluationContext;
  /**
   * Ruleset rendered on the server. Applied before the first render so server
   * output and hydration see the same flags. Ignored if the client already has
   * the same or a newer version. `null` (a failed server fetch) is ignored.
   */
  bootstrap?: RulesetV1 | null;
  children: ReactNode;
}

function contextKey(context: EvaluationContext | undefined): string {
  return context ? JSON.stringify(context) : '';
}

/**
 * Provides a ToggleClient and evaluation context to descendant components.
 */
export function ToggleProvider({ client: providedClient, context, bootstrap, children }: ToggleProviderProps) {
  const client = providedClient as unknown as AnyToggleClient;
  // Apply the server-rendered ruleset synchronously on the first render so
  // `renderToString` and hydration evaluate against it.
  useState(() => {
    if (bootstrap) client.applyBootstrap(bootstrap);
    return null;
  });

  // Later bootstrap props (e.g. after a server navigation) apply after commit.
  useEffect(() => {
    if (bootstrap) client.applyBootstrap(bootstrap);
  }, [client, bootstrap]);

  // Keep the client's own default context in sync for code that calls the client directly.
  const ctxKey = contextKey(context);
  useEffect(() => {
    if (context) client.setContext(context);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, ctxKey]);

  // Stable value while the context content is unchanged, so inline objects don't re-render everything.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = useMemo<ToggleReactContextValue>(() => ({ client, context }), [client, ctxKey]);

  return <ToggleContext.Provider value={value}>{children}</ToggleContext.Provider>;
}

function useToggleReactContext(): ToggleReactContextValue {
  const value = useContext(ToggleContext);
  if (!value) {
    throw new Error('Toggle hooks must be used inside <ToggleProvider>');
  }
  return value;
}

/** The client from the nearest provider, typed with your registered flags if any. */
export function useToggleClient(): ToggleClient<RegisteredFlags> {
  return useToggleReactContext().client as unknown as ToggleClient<RegisteredFlags>;
}

/** `useFlag` when flags are untyped: the return type follows the default value. */
export interface UntypedUseFlag {
  (flagKey: string, defaultValue: boolean, contextOverride?: EvaluationContext): boolean;
  (flagKey: string, defaultValue: string, contextOverride?: EvaluationContext): string;
  (flagKey: string, defaultValue: number, contextOverride?: EvaluationContext): number;
  <T extends JsonValue>(flagKey: string, defaultValue: T, contextOverride?: EvaluationContext): T;
}

/** `useFlag` when flags are registered: keys and default values are checked. */
export interface TypedUseFlag<F extends FlagShape<F>> {
  <K extends keyof F & string>(flagKey: K, defaultValue: F[K], contextOverride?: EvaluationContext): F[K];
}

/** `useFlagDetail` when flags are untyped. */
export interface UntypedUseFlagDetail {
  (flagKey: string, defaultValue: boolean, contextOverride?: EvaluationContext): EvaluationDetail<boolean>;
  (flagKey: string, defaultValue: string, contextOverride?: EvaluationContext): EvaluationDetail<string>;
  (flagKey: string, defaultValue: number, contextOverride?: EvaluationContext): EvaluationDetail<number>;
  <T extends JsonValue>(flagKey: string, defaultValue: T, contextOverride?: EvaluationContext): EvaluationDetail<T>;
}

/** `useFlagDetail` when flags are registered. */
export interface TypedUseFlagDetail<F extends FlagShape<F>> {
  <K extends keyof F & string>(
    flagKey: K,
    defaultValue: F[K],
    contextOverride?: EvaluationContext,
  ): EvaluationDetail<F[K]>;
}

type UseFlag = IsTypedFlags<RegisteredFlags> extends true ? TypedUseFlag<RegisteredFlags> : UntypedUseFlag;
type UseFlagDetail =
  IsTypedFlags<RegisteredFlags> extends true ? TypedUseFlagDetail<RegisteredFlags> : UntypedUseFlagDetail;

function useFlagDetailImpl<T extends JsonValue>(
  flagKey: string,
  defaultValue: T,
  contextOverride?: EvaluationContext,
): EvaluationDetail<T> {
  const { client, context: providerContext } = useToggleReactContext();
  const cacheRef = useRef<{
    ruleset: RulesetV1 | null;
    sig: string;
    detail: EvaluationDetail<T>;
  } | null>(null);

  const getSnapshot = () => {
    const ctx = contextOverride ?? providerContext ?? client.getContext();
    const ruleset = client.getRuleset();
    const sig = `${flagKey}:${JSON.stringify(ctx)}:${JSON.stringify(defaultValue)}`;
    const cached = cacheRef.current;
    if (cached && cached.ruleset === ruleset && cached.sig === sig) {
      return cached.detail;
    }
    const detail = client.evaluate<T>(flagKey, defaultValue, ctx);
    cacheRef.current = { ruleset, sig, detail };
    return detail;
  };

  return useSyncExternalStore(client.subscribe, getSnapshot, getSnapshot);
}

/**
 * Returns the flag value and re-renders when the ruleset or context changes.
 * The return type follows the default: `useFlag('x', false)` is `boolean`.
 * With registered flag types, the key and default value are type-checked.
 */
export const useFlag: UseFlag = function useFlag<T extends JsonValue>(
  flagKey: string,
  defaultValue: T,
  contextOverride?: EvaluationContext,
): T {
  return useFlagDetailImpl(flagKey, defaultValue, contextOverride).value;
} as UseFlag;

/**
 * Returns the full EvaluationDetail (value, variation, reason, bucket) and
 * re-renders on ruleset or context changes via useSyncExternalStore.
 */
export const useFlagDetail: UseFlagDetail = useFlagDetailImpl as UseFlagDetail;

/**
 * Evaluates all flags for the current context. Does not count exposures in telemetry.
 */
export function useAllFlags(contextOverride?: EvaluationContext): Record<string, EvaluationDetail<JsonValue>> {
  const { client, context: providerContext } = useToggleReactContext();
  const cacheRef = useRef<{
    ruleset: RulesetV1 | null;
    sig: string;
    all: Record<string, EvaluationDetail<JsonValue>>;
  } | null>(null);

  const getSnapshot = () => {
    const ctx = contextOverride ?? providerContext ?? client.getContext();
    const ruleset = client.getRuleset();
    const sig = JSON.stringify(ctx);
    const cached = cacheRef.current;
    if (cached && cached.ruleset === ruleset && cached.sig === sig) return cached.all;
    const all = client.allFlags(ctx, { recordExposure: false });
    cacheRef.current = { ruleset, sig, all };
    return all;
  };

  return useSyncExternalStore(client.subscribe, getSnapshot, getSnapshot);
}
