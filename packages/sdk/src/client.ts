import {
  base64UrlDecode,
  canonicalJson,
  evaluateAll,
  evaluateFlag,
  importSigningPublicKey,
  signingKeyId,
  verifyRulesetEd25519,
  type EvaluationContext,
  type EvaluationDetail,
  type JsonValue,
  type RulesetV1,
} from '@x1991/toggle-engine';

export interface ToggleStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
}

export interface TelemetryFlushBatch {
  environmentKey: string;
  rulesetVersion: number;
  counts: Array<{ flagKey: string; variationKey: string; count: number }>;
}

export type ToggleErrorCode =
  | 'UNAUTHORIZED'
  | 'HTTP_ERROR'
  | 'NETWORK_ERROR'
  | 'INVALID_RULESET'
  | 'SIGNATURE_INVALID'
  | 'SIGNING_KEY_INVALID'
  | 'NOT_CONFIGURED'
  | 'TIMEOUT'
  | 'CLOSED'
  | 'TELEMETRY_REJECTED';

/** Errors passed to `onError` and returned from `ready()` carry a machine-readable code. */
export class ToggleError extends Error {
  readonly code: ToggleErrorCode;
  readonly status?: number;

  constructor(code: ToggleErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'ToggleError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export type ReadyStatus = 'ready' | 'timeout' | 'error';

export interface ReadyResult {
  status: ReadyStatus;
  error?: Error;
}

export interface AllFlagsOptions {
  /** Count these evaluations in telemetry. Defaults to false. */
  recordExposure?: boolean;
}

/** Log sink. Every method is optional; messages never include user attributes. */
export interface ToggleLogger {
  debug?(message: string, ...data: unknown[]): void;
  info?(message: string, ...data: unknown[]): void;
  warn?(message: string, ...data: unknown[]): void;
  error?(message: string, ...data: unknown[]): void;
}

export interface ToggleClientOptions {
  /** SDK key (`tgl_srv_...` or `tgl_cli_...`). Optional when running strictly from `bootstrap`. */
  sdkKey?: string;
  /** Base URL of the Toggle service (defaults to https://toggle.x1991labs.com). */
  baseUrl?: string;
  /** Optional initial ruleset (for SSR hydration or zero-network offline fallback). */
  bootstrap?: RulesetV1 | null;
  /** Default evaluation context (may be omitted per call when passed directly). */
  context?: EvaluationContext;
  /** Polling interval in milliseconds (0 disables polling; default 30000). */
  refreshIntervalMs?: number;
  /** Enable SSE streaming from `/api/v1/sdk/stream` (default false). */
  streaming?: boolean;
  /**
   * The environment's Ed25519 public key (base64url, from the Environments page or
   * `GET /api/v1/sdk/verify`). When set, every ruleset from the network or from
   * `storage` must carry a valid signature by this key or it is rejected; the client
   * keeps serving the last ruleset it verified. `bootstrap` rulesets are trusted.
   */
  signingPublicKey?: string;
  /** Enable counts-only telemetry batching (default true when sdkKey is set). */
  telemetry?: boolean;
  /** Telemetry flush interval in ms (default 15000, 0 disables the timer). */
  telemetryFlushIntervalMs?: number;
  /** Optional persistence adapter (e.g. localStorage or custom store). */
  storage?: ToggleStorage;
  /** Custom fetch implementation (useful in tests or specialized runtimes). */
  fetch?: typeof globalThis.fetch;
  /** Called with network, auth, signature and telemetry errors. */
  onError?: (err: Error) => void;
  /**
   * Never touch the network: no ruleset fetches, streaming or telemetry. Flags come
   * from `bootstrap` and `storage` only. For tests, previews and air-gapped runs.
   */
  offline?: boolean;
  /** Where to send log messages. Default: nothing is logged (errors still reach `onError`). */
  logger?: ToggleLogger;
  /**
   * Log why every evaluation was served (variation, reason, rule, bucket) at debug
   * level, plus ruleset updates. Includes the context key and kind, never attributes.
   * Uses `logger`, or the console when no logger is given. Turn off in production.
   */
  debug?: boolean;
}

/** Emitted with `on('change')`: which flags may now evaluate differently. */
export interface FlagChangeEvent {
  flagKeys: string[];
  /** `ruleset`: a new ruleset was applied. `context`: `setContext` was called. */
  cause: 'ruleset' | 'context';
}

/** Emitted with `onFlagChange(key)`. */
export interface SingleFlagChangeEvent {
  flagKey: string;
  cause: 'ruleset' | 'context';
}

// ---------------------------------------------------------------------------
// Flag typing
// ---------------------------------------------------------------------------

/** Untyped flags: any key, any JSON value. */
export type FlagValues = Record<string, JsonValue>;

/** A map of flag key to value type, e.g. `{ 'new-nav': boolean; 'plan-limit': number }`. */
export type FlagShape<F> = { [K in keyof F]: JsonValue };

/**
 * Register your generated flag types once to type every client and hook:
 *
 * ```ts
 * import type { ToggleFlags } from './toggle-flags';
 * declare module '@x1991/toggle-sdk' {
 *   interface Register { flags: ToggleFlags }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Register {}

/** The registered flag map, or untyped flags when nothing is registered. */
export type RegisteredFlags = Register extends { flags: infer F extends FlagShape<F> } ? F : FlagValues;

/** True when `F` lists specific keys (generated types), false for `Record<string, ...>`. */
export type IsTypedFlags<F> = string extends keyof F ? false : true;

/** Keys of `F` whose value type is assignable to `V`. */
export type FlagKeysOfType<F, V> = { [K in keyof F & string]: F[K] extends V ? K : never }[keyof F & string];

/** Evaluation methods when flags are untyped: any key; the value type follows the default. */
export interface UntypedFlagEvaluators {
  bool(flagKey: string, defaultValue: boolean, context?: EvaluationContext): boolean;
  string(flagKey: string, defaultValue: string, context?: EvaluationContext): string;
  number(flagKey: string, defaultValue: number, context?: EvaluationContext): number;
  json(flagKey: string, defaultValue: boolean, context?: EvaluationContext): boolean;
  json(flagKey: string, defaultValue: string, context?: EvaluationContext): string;
  json(flagKey: string, defaultValue: number, context?: EvaluationContext): number;
  json<T extends JsonValue>(flagKey: string, defaultValue: T, context?: EvaluationContext): T;
  evaluate(flagKey: string, defaultValue: boolean, context?: EvaluationContext): EvaluationDetail<boolean>;
  evaluate(flagKey: string, defaultValue: string, context?: EvaluationContext): EvaluationDetail<string>;
  evaluate(flagKey: string, defaultValue: number, context?: EvaluationContext): EvaluationDetail<number>;
  evaluate<T extends JsonValue>(flagKey: string, defaultValue: T, context?: EvaluationContext): EvaluationDetail<T>;
}

/** Evaluation methods when flags are typed: keys and default values are checked. */
export interface TypedFlagEvaluators<F extends FlagShape<F>> {
  bool<K extends FlagKeysOfType<F, boolean>>(flagKey: K, defaultValue: F[K], context?: EvaluationContext): F[K];
  string<K extends FlagKeysOfType<F, string>>(flagKey: K, defaultValue: F[K], context?: EvaluationContext): F[K];
  number<K extends FlagKeysOfType<F, number>>(flagKey: K, defaultValue: F[K], context?: EvaluationContext): F[K];
  json<K extends keyof F & string>(flagKey: K, defaultValue: F[K], context?: EvaluationContext): F[K];
  evaluate<K extends keyof F & string>(
    flagKey: K,
    defaultValue: F[K],
    context?: EvaluationContext,
  ): EvaluationDetail<F[K]>;
}

/** The evaluators for a flag map: typed when it lists keys, untyped otherwise. */
export type FlagEvaluators<F extends FlagShape<F>> =
  IsTypedFlags<F> extends true ? TypedFlagEvaluators<F> : UntypedFlagEvaluators;

/** Everything a client does besides evaluating flags. */
export interface ToggleClientCore {
  /**
   * Starts the client (if needed) and resolves once the first ruleset is loaded,
   * loading fails, or `timeoutMs` passes (default 5000, 0 waits indefinitely).
   * Never rejects.
   */
  ready(timeoutMs?: number): Promise<ReadyResult>;
  /** Like `ready()`, but rejects when initialization fails or times out. */
  waitForInitialization(timeoutMs?: number): Promise<void>;
  /** Starts fetching, polling and streaming. Safe to call more than once. */
  start(): void;
  /** Returns true when a ruleset has been loaded (from network, cache, or bootstrap). */
  isReady(): boolean;
  /** Evaluates every flag. Does not count exposures unless `recordExposure: true`. */
  allFlags(context?: EvaluationContext, options?: AllFlagsOptions): Record<string, EvaluationDetail<JsonValue>>;
  getContext(): EvaluationContext;
  /** Replaces the default context and emits `change` for every flag. */
  setContext(context: EvaluationContext): void;
  getRuleset(): RulesetV1 | null;
  getEtag(): string | null;
  /**
   * Applies a trusted ruleset (for example one rendered on the server) if it is
   * newer than the current one. Returns true when it was applied.
   */
  applyBootstrap(ruleset: RulesetV1): boolean;
  /** Forces a conditional ruleset fetch (`If-None-Match`). Returns true if updated. */
  refresh(): Promise<boolean>;
  /** Flushes aggregated evaluation counts (flagKey + variationKey + count only). */
  flushTelemetry(): Promise<void>;
  /** Subscribes to ruleset or context updates. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void;
  /** Flags that may evaluate differently, after a ruleset update or `setContext`. */
  on(event: 'change', listener: (event: FlagChangeEvent) => void): () => void;
  /** Once, when the first ruleset is available. Called right away (async) if already ready. */
  on(event: 'ready', listener: () => void): () => void;
  /** Every error also passed to `onError`. */
  on(event: 'error', listener: (error: Error) => void): () => void;
  /** Called when one flag may evaluate differently. Returns an unsubscribe function. */
  onFlagChange(flagKey: string, listener: (event: SingleFlagChangeEvent) => void): () => void;
  /** Stops timers and streaming, and flushes remaining telemetry. Await it on shutdown. */
  close(): Promise<void>;
}

/**
 * A Toggle client. `F` maps flag keys to value types (generated by `toggle types`);
 * leave it out for untyped flags, or register it once with `Register`.
 */
export type ToggleClient<F extends FlagShape<F> = RegisteredFlags> = ToggleClientCore & FlagEvaluators<F>;

/** Any client, typed or not, seen through its untyped runtime API. */
export type AnyToggleClient = ToggleClientCore & UntypedFlagEvaluators;

const DEFAULT_BASE_URL = 'https://toggle.x1991labs.com';
const RULESET_SCHEMA = 'toggle.ruleset/v1';

/** Server limit for one telemetry batch. */
export const TELEMETRY_MAX_BATCH = 500;
/** Server limit for a single count value. */
const TELEMETRY_MAX_COUNT = 10_000_000;
/** Most distinct flag/variation pairs held in memory between flushes. */
const TELEMETRY_MAX_KEYS = 5_000;

/** Retries of the first ruleset fetch when nothing has loaded yet. */
const INITIAL_FETCH_RETRIES = 3;
const BACKOFF_BASE_MS = 1_000;
const INITIAL_BACKOFF_CAP_MS = 30_000;
const POLL_BACKOFF_CAP_MS = 5 * 60_000;
const STREAM_BACKOFF_CAP_MS = 30_000;
const RETRY_AFTER_CAP_MS = 60 * 60_000;
/** Polling is skipped while the stream has shown activity within this window. */
const STREAM_HEALTHY_WINDOW_MS = 30_000;

type RulesetSource = 'bootstrap' | 'storage' | 'poll' | 'stream';

interface IncomingRuleset {
  ruleset: unknown;
  source: RulesetSource;
  etag?: string | null;
  /** `X-Toggle-Signature` value (`ed25519=<base64url>`), from a header, stream event or cache. */
  signature?: string | null;
  /** `X-Toggle-Key-Id` of the key that signed it, when known. */
  keyId?: string | null;
}

type ApplyResult =
  | { kind: 'applied' }
  | { kind: 'unchanged' }
  | { kind: 'stale' }
  | { kind: 'rejected'; error: ToggleError };

type FetchOutcome =
  | { kind: 'updated' }
  | { kind: 'unchanged' }
  | { kind: 'fatal'; error: ToggleError }
  | { kind: 'failed'; error: ToggleError; retryAfterMs?: number };

type Timer = ReturnType<typeof setTimeout>;

function unrefTimer(timer: Timer): Timer {
  const t = timer as { unref?: () => void };
  if (typeof t.unref === 'function') t.unref();
  return timer;
}

/** Exponential backoff with "equal jitter": a random delay between half and all of the step. */
function backoffDelay(baseMs: number, attempt: number, capMs: number): number {
  const step = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(step / 2 + Math.random() * (step / 2));
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  let ms: number | undefined;
  if (/^\d+$/.test(trimmed)) {
    ms = Number(trimmed) * 1_000;
  } else {
    const at = Date.parse(trimmed);
    if (!Number.isNaN(at)) ms = Math.max(0, at - Date.now());
  }
  return ms === undefined ? undefined : Math.min(ms, RETRY_AFTER_CAP_MS);
}

function isRuleset(value: unknown): value is RulesetV1 {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<RulesetV1>;
  return (
    r.schema === RULESET_SCHEMA &&
    typeof r.version === 'number' &&
    typeof r.environmentKey === 'string' &&
    !!r.flags &&
    typeof r.flags === 'object'
  );
}

const SEGMENT_OPERATORS = new Set(['segment_match', 'not_segment_match']);

function referencedSegments(clauses: Array<{ operator: string; values: JsonValue[] }>): string[] {
  const out: string[] = [];
  for (const clause of clauses) {
    if (!SEGMENT_OPERATORS.has(clause.operator)) continue;
    for (const v of clause.values) if (typeof v === 'string') out.push(v);
  }
  return out;
}

/**
 * Keys of flags that may evaluate differently between two rulesets: flags that were
 * added, removed or edited, plus flags that use a changed segment (directly or via
 * another segment) or depend on a changed prerequisite flag.
 */
export function changedFlagKeys(prev: RulesetV1 | null, next: RulesetV1 | null): string[] {
  if (!next) return prev ? Object.keys(prev.flags) : [];
  const prevFlags = prev?.flags ?? {};
  const prevSegments = prev?.segments ?? {};
  const changedSegments = new Set<string>();
  for (const key of new Set([...Object.keys(prevSegments), ...Object.keys(next.segments)])) {
    const a = prevSegments[key];
    const b = next.segments[key];
    if (!a || !b || canonicalJson(a) !== canonicalJson(b)) changedSegments.add(key);
  }
  // A segment that matches through a changed segment changes too.
  for (let grew = true; grew; ) {
    grew = false;
    for (const [key, seg] of Object.entries(next.segments)) {
      if (changedSegments.has(key)) continue;
      if (seg.rules.some((r) => referencedSegments(r.clauses).some((k) => changedSegments.has(k)))) {
        changedSegments.add(key);
        grew = true;
      }
    }
  }
  const changed = new Set<string>();
  for (const key of new Set([...Object.keys(prevFlags), ...Object.keys(next.flags)])) {
    const a = prevFlags[key];
    const b = next.flags[key];
    if (!a || !b || canonicalJson(a) !== canonicalJson(b)) changed.add(key);
    else if (b.rules.some((r) => referencedSegments(r.clauses).some((k) => changedSegments.has(k)))) changed.add(key);
  }
  for (let grew = true; grew; ) {
    grew = false;
    for (const [key, flag] of Object.entries(next.flags)) {
      if (changed.has(key)) continue;
      if (flag.prerequisites.some((p) => changed.has(p.flagKey))) {
        changed.add(key);
        grew = true;
      }
    }
  }
  return Array.from(changed);
}

function describeDetail(detail: EvaluationDetail<JsonValue>, context: EvaluationContext): string {
  const parts = [detail.variation === null ? 'default value' : `variation "${detail.variation}"`, detail.reason];
  if (detail.ruleId) parts.push(`rule "${detail.ruleId}"`);
  if (detail.bucket !== undefined) parts.push(`bucket ${detail.bucket}`);
  if (detail.errorCode) parts.push(`errorCode ${detail.errorCode}`);
  if (detail.errorCode === 'BUCKET_BY_MISSING') parts.push('context has no value for the rollout\'s bucketBy attribute');
  return `"${detail.key}" = ${JSON.stringify(detail.value)} (${parts.join(', ')}) for ${context.kind ?? 'user'} "${context.key}"`;
}

function toToggleError(err: unknown, fallback: ToggleErrorCode): ToggleError {
  if (err instanceof ToggleError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new ToggleError(fallback, message);
}

/**
 * Creates a client. Pass your generated flag types to check keys and values:
 * `createToggleClient<ToggleFlags>({ ... })`.
 */
export function createToggleClient<F extends FlagShape<F> = RegisteredFlags>(
  options: ToggleClientOptions = {},
): ToggleClient<F> {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const offline = options.offline === true;
  const sdkKey = options.sdkKey?.trim() || '';
  const refreshIntervalMs = Math.max(0, options.refreshIntervalMs ?? 30_000);
  const telemetryEnabled = !offline && (options.telemetry ?? Boolean(sdkKey)) && Boolean(sdkKey);
  const telemetryFlushMs = options.telemetryFlushIntervalMs ?? 15_000;
  const cacheKey = sdkKey ? `toggle:ruleset:${sdkKey.slice(0, 16)}` : 'toggle:ruleset:bootstrap';
  // Resolved lazily so a fetch polyfill installed after construction is still picked up.
  const getFetch = (): typeof globalThis.fetch | undefined => options.fetch ?? globalThis.fetch;

  let currentContext: EvaluationContext = options.context ?? { key: 'anonymous' };
  let currentRuleset: RulesetV1 | null = null;
  let currentEtag: string | null = null;
  let closed = false;
  let started = false;
  /** Set after a 401/403: the key is wrong, so all network activity stops. */
  let fatal = false;

  // Readiness
  let readyState: 'pending' | 'ready' | 'error' = 'pending';
  let readyError: Error | undefined;
  const readyWaiters = new Set<(result: ReadyResult) => void>();

  // Polling
  let pollTimer: Timer | null = null;
  let pollFailures = 0;
  let networkLoaded = false;
  let inflightFetch: Promise<FetchOutcome> | null = null;

  // Streaming
  let streamAbort: AbortController | null = null;
  let streamTimer: Timer | null = null;
  let streamAttempts = 0;
  let streamRetryMs: number | null = null;
  let streamConnected = false;
  let streamLastActivity = 0;

  // Telemetry: `${flagKey}\0${variationKey}` -> count
  const telemetryCounts = new Map<string, number>();
  let telemetryTimer: ReturnType<typeof setInterval> | null = null;
  let telemetryRejectReported = false;
  let removePageHide: (() => void) | null = null;

  const listeners = new Set<() => void>();
  const changeListeners = new Set<(event: FlagChangeEvent) => void>();
  const flagListeners = new Map<string, Set<(event: SingleFlagChangeEvent) => void>>();
  const readyListeners = new Set<() => void>();
  const errorListeners = new Set<(error: Error) => void>();

  // Logging: silent unless a logger is given or debug is on.
  const consoleLogger: ToggleLogger | undefined =
    typeof console === 'undefined'
      ? undefined
      : {
          debug: (m, ...d) => console.debug(m, ...d),
          info: (m, ...d) => console.info(m, ...d),
          warn: (m, ...d) => console.warn(m, ...d),
          error: (m, ...d) => console.error(m, ...d),
        };
  const logger: ToggleLogger | undefined = options.logger ?? (options.debug ? consoleLogger : undefined);
  const debugOn = options.debug === true;
  const log = (level: keyof ToggleLogger, message: string, ...data: unknown[]) => {
    if (!logger) return;
    if (level === 'debug' && !debugOn) return;
    try {
      logger[level]?.(`[toggle] ${message}`, ...data);
    } catch {
      /* a throwing logger must not break the client */
    }
  };

  const callSafely = <A>(fn: (arg: A) => void, arg: A) => {
    try {
      fn(arg);
    } catch {
      /* isolate listener errors */
    }
  };

  const emitChange = (flagKeys: string[], cause: FlagChangeEvent['cause']) => {
    if (flagKeys.length === 0) return;
    for (const listener of Array.from(changeListeners)) callSafely(listener, { flagKeys, cause });
    for (const flagKey of flagKeys) {
      const set = flagListeners.get(flagKey);
      if (!set) continue;
      for (const listener of Array.from(set)) callSafely(listener, { flagKey, cause });
    }
  };

  const hasChangeListeners = () => changeListeners.size > 0 || flagListeners.size > 0;

  const notify = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        /* isolate subscriber errors */
      }
    }
  };

  const reportError = (err: unknown) => {
    const error = err instanceof Error ? err : new Error(String(err));
    log('error', error.message);
    for (const listener of Array.from(errorListeners)) callSafely(listener, error);
    if (!options.onError) return;
    try {
      options.onError(error);
    } catch {
      /* a throwing onError must not break the client */
    }
  };

  const settleReady = (status: 'ready' | 'error', error?: Error) => {
    if (status === 'ready') {
      const first = readyState !== 'ready';
      readyState = 'ready';
      readyError = undefined;
      if (first) {
        log('info', `ready with ruleset v${currentRuleset?.version ?? 0}`);
        const pending = Array.from(readyListeners);
        readyListeners.clear();
        for (const listener of pending) callSafely(listener, undefined);
      }
    } else {
      if (readyState === 'ready') return;
      readyState = 'error';
      readyError = error;
    }
    const result: ReadyResult = status === 'ready' ? { status } : { status, ...(error ? { error } : {}) };
    for (const waiter of Array.from(readyWaiters)) waiter(result);
    readyWaiters.clear();
  };

  // ---------------------------------------------------------------------------
  // The single path every ruleset takes: bootstrap, storage, poll and stream.
  // ---------------------------------------------------------------------------

  const commitRuleset = (input: IncomingRuleset, ruleset: RulesetV1): ApplyResult => {
    const current = currentRuleset;
    // Never go backwards: a cached or delayed response must not undo a newer ruleset.
    if (current && ruleset.version < current.version) {
      return { kind: 'stale' };
    }
    const fromNetwork = input.source === 'poll' || input.source === 'stream';
    const newer = !current || ruleset.version > current.version;
    // For an equal version the network wins only if it is a different build.
    const changed = newer || (fromNetwork && current !== null && ruleset.generatedAt !== current.generatedAt);

    const previous = currentRuleset;
    if (input.source === 'poll' && input.etag !== undefined) {
      currentEtag = input.etag;
    } else if (input.source === 'storage' && changed && input.etag !== undefined) {
      currentEtag = input.etag;
    } else if (input.source === 'stream' && changed) {
      // The ETag we hold described the previous ruleset.
      currentEtag = null;
    }
    if (changed) currentRuleset = ruleset;
    // A 200 from polling means the ETag moved; the stream resends the same ruleset on
    // every reconnect, so only persist stream rulesets that actually changed.
    if (input.source === 'poll' || (input.source === 'stream' && changed)) {
      void saveToStorage(ruleset, currentEtag, input.signature ?? null, input.keyId ?? null);
    }
    // Polling settles readiness itself once the request has fully finished.
    if ((input.source === 'stream' || input.source === 'bootstrap') && currentRuleset) {
      settleReady('ready');
    }
    if (changed) {
      log('info', `applied ruleset v${ruleset.version} from ${input.source}`);
      const flagKeys = hasChangeListeners() ? changedFlagKeys(previous, ruleset) : [];
      notify();
      emitChange(flagKeys, 'ruleset');
      return { kind: 'applied' };
    }
    return { kind: 'unchanged' };
  };

  // Signature verification (Ed25519, environment public key).
  let verifier: { key: Promise<CryptoKey>; keyId: Promise<string> } | null = null;
  let verifierError: ToggleError | null = null;
  const signingPublicKey = options.signingPublicKey?.trim();
  if (signingPublicKey) {
    const raw = base64UrlDecode(signingPublicKey);
    if (!raw || raw.length !== 32) {
      verifierError = new ToggleError(
        'SIGNING_KEY_INVALID',
        'signingPublicKey is not a base64url Ed25519 public key (32 bytes). Copy it from the Environments page or GET /api/v1/sdk/verify.',
      );
    }
  }
  const getVerifier = () => {
    if (!verifier && signingPublicKey) {
      const key = importSigningPublicKey(signingPublicKey);
      const keyId = signingKeyId(signingPublicKey);
      key.catch(() => undefined);
      keyId.catch(() => undefined);
      verifier = { key, keyId };
    }
    return verifier;
  };

  const verifyIncoming = async (input: IncomingRuleset, ruleset: RulesetV1): Promise<ToggleError | null> => {
    if (verifierError) return verifierError;
    if (!input.signature) {
      return new ToggleError('SIGNATURE_INVALID', `Ruleset signature missing (${input.source}); rejected it.`);
    }
    const v = getVerifier()!;
    let ok = false;
    try {
      ok = await verifyRulesetEd25519(ruleset, input.signature, await v.key);
    } catch {
      ok = false;
    }
    if (ok) return null;
    let expectedId: string | null = null;
    try {
      expectedId = await v.keyId;
    } catch {
      /* reported as a plain failure below */
    }
    if (input.keyId && expectedId && input.keyId !== expectedId) {
      return new ToggleError(
        'SIGNATURE_INVALID',
        `Ruleset was signed with key ${input.keyId}, but signingPublicKey is key ${expectedId}. ` +
          "The environment's signing key was probably rotated: update signingPublicKey from the Environments page.",
      );
    }
    return new ToggleError('SIGNATURE_INVALID', `Ruleset signature verification failed (${input.source}); rejected it.`);
  };

  const applyRuleset = (input: IncomingRuleset): Promise<ApplyResult> => {
    const ruleset = input.ruleset;
    if (!isRuleset(ruleset)) {
      return Promise.resolve({
        kind: 'rejected',
        error: new ToggleError('INVALID_RULESET', `Invalid ruleset from ${input.source}`),
      });
    }
    // Bootstrap rulesets come from the application's own code and are trusted.
    if (signingPublicKey && input.source !== 'bootstrap') {
      return verifyIncoming(input, ruleset).then((error): ApplyResult => {
        if (error) return { kind: 'rejected', error };
        return closed ? { kind: 'unchanged' } : commitRuleset(input, ruleset);
      });
    }
    // No verification needed: commit synchronously so bootstrap is usable immediately.
    return Promise.resolve(commitRuleset(input, ruleset));
  };

  const loadFromStorage = async () => {
    if (!options.storage) return;
    try {
      const raw = await options.storage.getItem(cacheKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        etag?: string | null;
        signature?: string | null;
        keyId?: string | null;
        ruleset?: unknown;
      };
      const result = await applyRuleset({
        ruleset: parsed?.ruleset,
        source: 'storage',
        etag: parsed?.etag ?? null,
        signature: parsed?.signature ?? null,
        keyId: parsed?.keyId ?? null,
      });
      if (result.kind === 'rejected') reportError(result.error);
    } catch {
      /* ignore corrupted cache */
    }
  };

  const saveToStorage = async (
    ruleset: RulesetV1,
    etag: string | null,
    signature: string | null,
    keyId: string | null,
  ) => {
    if (!options.storage) return;
    try {
      await options.storage.setItem(cacheKey, JSON.stringify({ etag, signature, keyId, ruleset }));
    } catch {
      /* storage quota errors should never break evaluation */
    }
  };

  // ---------------------------------------------------------------------------
  // Network: ruleset fetch
  // ---------------------------------------------------------------------------

  const stopNetwork = () => {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (streamTimer) clearTimeout(streamTimer);
    streamTimer = null;
    streamAbort?.abort();
    streamAbort = null;
    streamConnected = false;
    if (telemetryTimer) clearInterval(telemetryTimer);
    telemetryTimer = null;
  };

  const handleFatal = (error: ToggleError) => {
    if (fatal) return;
    fatal = true;
    stopNetwork();
    reportError(error);
    settleReady('error', error);
  };

  const authError = (status: number) =>
    new ToggleError(
      'UNAUTHORIZED',
      `SDK key rejected (${status}) by ${baseUrl}. Check the env variable holding it (TOGGLE_SDK_KEY, or your public client key variable in a browser); network activity has stopped until you create a new client.`,
      status,
    );

  const doFetchRuleset = async (): Promise<FetchOutcome> => {
    const fetchImpl = getFetch();
    if (offline) return { kind: 'unchanged' };
    if (!sdkKey || !fetchImpl) {
      return { kind: 'failed', error: new ToggleError(
          'NOT_CONFIGURED',
          'No sdkKey or fetch implementation. Pass sdkKey (for example process.env.TOGGLE_SDK_KEY), and a fetch on runtimes without one.',
        ) };
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${sdkKey}`,
      Accept: 'application/json',
    };
    if (currentEtag) headers['If-None-Match'] = currentEtag;

    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl}/api/v1/sdk/ruleset`, { method: 'GET', headers });
    } catch (err) {
      return { kind: 'failed', error: toToggleError(err, 'NETWORK_ERROR') };
    }

    if (res.status === 304) return { kind: 'unchanged' };
    if (res.status === 401 || res.status === 403) return { kind: 'fatal', error: authError(res.status) };
    if (!res.ok) {
      const retryAfterMs =
        res.status === 429 || res.status === 503 ? parseRetryAfter(res.headers.get('Retry-After')) : undefined;
      return {
        kind: 'failed',
        error: new ToggleError('HTTP_ERROR', `Ruleset fetch failed with HTTP ${res.status}`, res.status),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }

    let payload: unknown;
    try {
      payload = await res.json();
    } catch {
      return { kind: 'failed', error: new ToggleError('INVALID_RULESET', 'Ruleset response was not valid JSON') };
    }
    const result = await applyRuleset({
      ruleset: payload,
      source: 'poll',
      etag: res.headers.get('ETag'),
      signature: res.headers.get('X-Toggle-Signature'),
      keyId: res.headers.get('X-Toggle-Key-Id'),
    });
    if (result.kind === 'rejected') return { kind: 'failed', error: result.error };
    return result.kind === 'applied' ? { kind: 'updated' } : { kind: 'unchanged' };
  };

  /** Fetches the ruleset once; concurrent callers share the same request. */
  const fetchRuleset = (): Promise<FetchOutcome> => {
    if (inflightFetch) return inflightFetch;
    const p: Promise<FetchOutcome> = doFetchRuleset()
      .catch((err): FetchOutcome => ({ kind: 'failed', error: toToggleError(err, 'NETWORK_ERROR') }))
      .then((outcome) => {
      if (inflightFetch === p) inflightFetch = null;
      if (outcome.kind === 'fatal') {
        handleFatal(outcome.error);
      } else if (outcome.kind === 'failed') {
        reportError(outcome.error);
      } else {
        networkLoaded = true;
        if (currentRuleset) settleReady('ready');
      }
      return outcome;
    });
    inflightFetch = p;
    return p;
  };

  const schedulePoll = (delayMs: number) => {
    if (closed || fatal) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollTick();
    }, delayMs);
    // Periodic polling must not keep a Node process alive; initial retries may.
    if (networkLoaded || pollFailures > INITIAL_FETCH_RETRIES) unrefTimer(pollTimer);
  };

  const failureDelay = (failures: number, retryAfterMs?: number) => {
    const delay =
      currentRuleset && networkLoaded && refreshIntervalMs > 0
        ? backoffDelay(refreshIntervalMs, failures - 1, Math.max(refreshIntervalMs, POLL_BACKOFF_CAP_MS))
        : backoffDelay(BACKOFF_BASE_MS, failures - 1, INITIAL_BACKOFF_CAP_MS);
    return retryAfterMs !== undefined ? Math.max(retryAfterMs, delay) : delay;
  };

  const streamHealthy = () =>
    streamConnected && Date.now() - streamLastActivity < STREAM_HEALTHY_WINDOW_MS;

  const pollTick = async () => {
    if (closed || fatal) return;
    if (networkLoaded && streamHealthy()) {
      // The stream delivers updates; polling is only the fallback.
      if (refreshIntervalMs > 0) schedulePoll(refreshIntervalMs);
      return;
    }
    const outcome = await fetchRuleset();
    if (closed || fatal || outcome.kind === 'fatal') return;

    if (outcome.kind === 'failed') {
      pollFailures += 1;
      if (readyState === 'pending') {
        if (currentRuleset) {
          // Cached ruleset from storage: usable while we keep retrying.
          settleReady('ready');
        } else if (pollFailures > INITIAL_FETCH_RETRIES) {
          settleReady('error', outcome.error);
        }
      }
      const keepTrying = refreshIntervalMs > 0 || (!networkLoaded && pollFailures <= INITIAL_FETCH_RETRIES);
      if (keepTrying) schedulePoll(failureDelay(pollFailures, outcome.retryAfterMs));
      return;
    }

    pollFailures = 0;
    if (refreshIntervalMs > 0) schedulePoll(refreshIntervalMs);
  };

  // ---------------------------------------------------------------------------
  // Network: SSE stream
  // ---------------------------------------------------------------------------

  const scheduleReconnect = (retryAfterMs?: number) => {
    if (closed || fatal || !options.streaming) return;
    const base = streamRetryMs ?? BACKOFF_BASE_MS;
    let delay = backoffDelay(base, streamAttempts, STREAM_BACKOFF_CAP_MS);
    if (streamRetryMs !== null) delay = Math.max(delay, streamRetryMs);
    if (retryAfterMs !== undefined) delay = Math.max(delay, retryAfterMs);
    streamAttempts += 1;
    if (streamTimer) clearTimeout(streamTimer);
    streamTimer = unrefTimer(
      setTimeout(() => {
        streamTimer = null;
        connectStream();
      }, delay),
    );
  };

  const handleStreamEvent = async (eventType: string, data: string) => {
    if (eventType !== 'ruleset' && eventType !== 'update') return;
    let parsed: { version?: unknown; ruleset?: unknown; signature?: unknown; keyId?: unknown };
    try {
      parsed = JSON.parse(data) as typeof parsed;
    } catch {
      return; /* ignore malformed SSE data */
    }
    if (parsed.ruleset !== undefined) {
      // Events carry the same signature as the ruleset endpoint; the apply path verifies it.
      const result = await applyRuleset({
        ruleset: parsed.ruleset,
        source: 'stream',
        signature: typeof parsed.signature === 'string' ? parsed.signature : null,
        keyId: typeof parsed.keyId === 'string' ? parsed.keyId : null,
      });
      if (result.kind === 'rejected') reportError(result.error);
      return;
    }
    // A version-only announcement: fetch the ruleset if it is newer.
    if (typeof parsed.version === 'number' && parsed.version > (currentRuleset?.version ?? -1)) {
      await fetchRuleset();
    }
  };

  const connectStream = () => {
    const fetchImpl = getFetch();
    if (offline || !options.streaming || !sdkKey || !fetchImpl || closed || fatal) return;
    streamAbort?.abort();
    const controller = new AbortController();
    streamAbort = controller;

    void (async () => {
      let retryAfterMs: number | undefined;
      try {
        const res = await fetchImpl(`${baseUrl}/api/v1/sdk/stream`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${sdkKey}`,
            Accept: 'text/event-stream',
          },
          signal: controller.signal,
        });
        if (res.status === 401 || res.status === 403) {
          handleFatal(authError(res.status));
          return;
        }
        if (!res.ok || !res.body) {
          if (res.status === 429 || res.status === 503) {
            retryAfterMs = parseRetryAfter(res.headers.get('Retry-After'));
          }
          throw new ToggleError('HTTP_ERROR', `Stream failed with HTTP ${res.status}`, res.status);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let eventType = '';
        let dataLines: string[] = [];

        const processLine = async (line: string) => {
          if (line === '') {
            if (dataLines.length > 0) {
              const type = eventType || 'message';
              const data = dataLines.join('\n');
              eventType = '';
              dataLines = [];
              // A dispatched event means the connection is good: reset backoff.
              streamAttempts = 0;
              streamConnected = true;
              await handleStreamEvent(type, data);
            } else {
              eventType = '';
            }
            return;
          }
          if (line.startsWith(':')) return; // comment / keepalive
          const colon = line.indexOf(':');
          const field = colon === -1 ? line : line.slice(0, colon);
          let value = colon === -1 ? '' : line.slice(colon + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'event') eventType = value;
          else if (field === 'data') dataLines.push(value);
          else if (field === 'retry' && /^\d+$/.test(value)) streamRetryMs = Number(value);
        };

        for (;;) {
          const { done, value } = await reader.read();
          if (closed || controller.signal.aborted) break;
          if (done) break;
          streamLastActivity = Date.now();
          buffer += decoder.decode(value, { stream: true });
          for (;;) {
            const match = /\r\n|\r|\n/.exec(buffer);
            if (!match) break;
            // A trailing \r might be the first half of \r\n split across chunks.
            if (match[0] === '\r' && match.index === buffer.length - 1) break;
            const line = buffer.slice(0, match.index);
            buffer = buffer.slice(match.index + match[0].length);
            await processLine(line);
          }
        }
      } catch (err) {
        if (closed || controller.signal.aborted) return;
        // Plain disconnects are expected (the server rotates streams), so only
        // report HTTP errors from the server.
        if (err instanceof ToggleError && err.code === 'HTTP_ERROR') reportError(err);
      } finally {
        if (streamAbort === controller) {
          streamAbort = null;
          streamConnected = false;
        }
      }
      if (!closed && !fatal && !controller.signal.aborted) scheduleReconnect(retryAfterMs);
    })();
  };

  // ---------------------------------------------------------------------------
  // Telemetry
  // ---------------------------------------------------------------------------

  const addCount = (key: string, count: number) => {
    const existing = telemetryCounts.get(key);
    if (existing === undefined && telemetryCounts.size >= TELEMETRY_MAX_KEYS) return;
    telemetryCounts.set(key, Math.min(TELEMETRY_MAX_COUNT, (existing ?? 0) + count));
  };

  const recordTelemetry = (detail: EvaluationDetail<JsonValue>) => {
    if (!telemetryEnabled || !detail.variation || fatal || closed) return;
    addCount(`${detail.key}\0${detail.variation}`, 1);
  };

  const sendTelemetryBatch = async (
    fetchImpl: typeof globalThis.fetch,
    batch: TelemetryFlushBatch,
    keepalive: boolean,
  ): Promise<'ok' | 'drop' | 'retry'> => {
    try {
      const res = await fetchImpl(`${baseUrl}/api/v1/sdk/telemetry`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sdkKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(batch),
        ...(keepalive ? { keepalive: true } : {}),
      });
      if (res.ok) return 'ok';
      if (res.status === 429 || res.status >= 500) {
        reportError(new ToggleError('HTTP_ERROR', `Telemetry flush failed with HTTP ${res.status}`, res.status));
        return 'retry';
      }
      if (!telemetryRejectReported) {
        telemetryRejectReported = true;
        reportError(
          new ToggleError(
            'TELEMETRY_REJECTED',
            `Telemetry batch rejected with HTTP ${res.status}; dropping it.`,
            res.status,
          ),
        );
      }
      return 'drop';
    } catch (err) {
      reportError(toToggleError(err, 'NETWORK_ERROR'));
      return 'retry';
    }
  };

  const flushTelemetryInternal = async (keepalive: boolean): Promise<void> => {
    const fetchImpl = getFetch();
    if (!telemetryEnabled || !fetchImpl || telemetryCounts.size === 0 || !currentRuleset) return;
    const environmentKey = currentRuleset.environmentKey;
    const rulesetVersion = currentRuleset.version;
    const snapshot = Array.from(telemetryCounts.entries());
    telemetryCounts.clear();

    const toCount = ([composite, count]: [string, number]) => {
      const sep = composite.indexOf('\0');
      return { flagKey: composite.slice(0, sep), variationKey: composite.slice(sep + 1), count };
    };

    for (let i = 0; i < snapshot.length; i += TELEMETRY_MAX_BATCH) {
      const chunk = snapshot.slice(i, i + TELEMETRY_MAX_BATCH);
      const outcome = await sendTelemetryBatch(
        fetchImpl,
        { environmentKey, rulesetVersion, counts: chunk.map(toCount) },
        keepalive,
      );
      if (outcome === 'retry') {
        // Put back this batch and everything not yet sent; try again next flush.
        for (const [key, count] of snapshot.slice(i)) addCount(key, count);
        return;
      }
    }
  };

  const flushTelemetry = () => flushTelemetryInternal(false);

  const installPageHide = () => {
    const w = (globalThis as { window?: { addEventListener?: unknown; removeEventListener?: unknown } }).window;
    if (!telemetryEnabled || !w || typeof w.addEventListener !== 'function') return;
    const win = w as {
      addEventListener: (type: string, fn: () => void) => void;
      removeEventListener: (type: string, fn: () => void) => void;
    };
    const onPageHide = () => {
      void flushTelemetryInternal(true);
    };
    win.addEventListener('pagehide', onPageHide);
    removePageHide = () => win.removeEventListener('pagehide', onPageHide);
  };

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------

  const start = () => {
    if (started || closed) return;
    started = true;

    installPageHide();
    if (telemetryEnabled && telemetryFlushMs > 0) {
      telemetryTimer = setInterval(() => {
        void flushTelemetry();
      }, telemetryFlushMs);
      unrefTimer(telemetryTimer);
    }

    if (verifierError) reportError(verifierError);

    void (async () => {
      await loadFromStorage();
      if (closed) return;
      if (offline) {
        if (currentRuleset) settleReady('ready');
        else {
          settleReady(
            'error',
            new ToggleError('NOT_CONFIGURED', 'Offline mode needs a bootstrap ruleset or a cached one in storage'),
          );
        }
        return;
      }
      if (!sdkKey) {
        if (currentRuleset) settleReady('ready');
        else settleReady('error', new ToggleError(
            'NOT_CONFIGURED',
            'No sdkKey or bootstrap ruleset provided. Pass sdkKey: process.env.TOGGLE_SDK_KEY on servers, or your public client key variable in browsers.',
          ));
        return;
      }
      await pollTick();
      if (options.streaming && !closed && !fatal) connectStream();
    })();
  };

  const ready = (timeoutMs = 5_000): Promise<ReadyResult> => {
    start();
    if (readyState === 'ready') return Promise.resolve({ status: 'ready' });
    if (readyState === 'error') {
      return Promise.resolve({ status: 'error', ...(readyError ? { error: readyError } : {}) });
    }
    return new Promise<ReadyResult>((resolve) => {
      let timer: Timer | null = null;
      const waiter = (result: ReadyResult) => {
        if (timer) clearTimeout(timer);
        resolve(result);
      };
      readyWaiters.add(waiter);
      if (timeoutMs > 0) {
        // Deliberately not unref'd: `await client.ready()` at the top level of a
        // Node script must not let the process exit. Cleared as soon as we settle.
        timer = setTimeout(() => {
          readyWaiters.delete(waiter);
          resolve(
            currentRuleset
              ? { status: 'ready' }
              : {
                  status: 'timeout',
                  error: new ToggleError('TIMEOUT', `Toggle did not load a ruleset within ${timeoutMs} ms`),
                },
          );
        }, timeoutMs);
      }
    });
  };

  const waitForInitialization = async (timeoutMs?: number): Promise<void> => {
    const result = await ready(timeoutMs);
    if (result.status !== 'ready') {
      throw result.error ?? new ToggleError('TIMEOUT', 'Toggle client did not initialize');
    }
  };

  const evaluate = <T extends JsonValue>(
    flagKey: string,
    defaultValue: T,
    context?: EvaluationContext,
  ): EvaluationDetail<T> => {
    start();
    const ctx = context ?? currentContext;
    const detail = evaluateFlag(currentRuleset, flagKey, ctx, defaultValue);
    recordTelemetry(detail);
    if (debugOn) log('debug', describeDetail(detail, ctx));
    return detail;
  };

  if (options.bootstrap) {
    void applyRuleset({ ruleset: options.bootstrap, source: 'bootstrap' });
  }

  const on = (event: 'change' | 'ready' | 'error', listener: (arg: never) => void): (() => void) => {
    if (event === 'change') {
      const l = listener as (e: FlagChangeEvent) => void;
      changeListeners.add(l);
      start();
      return () => {
        changeListeners.delete(l);
      };
    }
    if (event === 'error') {
      const l = listener as (e: Error) => void;
      errorListeners.add(l);
      return () => {
        errorListeners.delete(l);
      };
    }
    const l = listener as () => void;
    let active = true;
    if (readyState === 'ready') {
      void Promise.resolve().then(() => {
        if (active) callSafely(l, undefined);
      });
    } else {
      readyListeners.add(l);
    }
    start();
    return () => {
      active = false;
      readyListeners.delete(l);
    };
  };

  const client: ToggleClientCore & UntypedFlagEvaluators = {
    ready,
    waitForInitialization,
    start,
    isReady: () => currentRuleset !== null,
    bool: (flagKey: string, defaultValue: boolean, context?: EvaluationContext) =>
      evaluate(flagKey, defaultValue, context).value,
    string: (flagKey: string, defaultValue: string, context?: EvaluationContext) =>
      evaluate(flagKey, defaultValue, context).value,
    number: (flagKey: string, defaultValue: number, context?: EvaluationContext) =>
      evaluate(flagKey, defaultValue, context).value,
    json: <T extends JsonValue>(flagKey: string, defaultValue: T, context?: EvaluationContext): T =>
      evaluate<T>(flagKey, defaultValue, context).value,
    evaluate,
    allFlags: (context, allOptions) => {
      start();
      const results = evaluateAll(currentRuleset, context ?? currentContext);
      if (allOptions?.recordExposure) {
        for (const detail of Object.values(results)) recordTelemetry(detail);
      }
      return results;
    },
    getContext: () => currentContext,
    setContext: (context) => {
      currentContext = context;
      notify();
      emitChange(Object.keys(currentRuleset?.flags ?? {}), 'context');
    },
    getRuleset: () => currentRuleset,
    getEtag: () => currentEtag,
    applyBootstrap: (ruleset) => {
      if (!isRuleset(ruleset)) return false;
      if (currentRuleset && ruleset.version <= currentRuleset.version) return false;
      void applyRuleset({ ruleset, source: 'bootstrap' });
      return currentRuleset === ruleset;
    },
    refresh: async () => {
      if (closed || fatal || offline) return false;
      const outcome = await fetchRuleset();
      return outcome.kind === 'updated';
    },
    flushTelemetry,
    subscribe: (listener) => {
      start();
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    on: on as ToggleClientCore['on'],
    onFlagChange: (flagKey, listener) => {
      let set = flagListeners.get(flagKey);
      if (!set) {
        set = new Set();
        flagListeners.set(flagKey, set);
      }
      set.add(listener);
      start();
      return () => {
        const current = flagListeners.get(flagKey);
        current?.delete(listener);
        if (current && current.size === 0) flagListeners.delete(flagKey);
      };
    },
    close: async () => {
      if (closed) return;
      closed = true;
      stopNetwork();
      removePageHide?.();
      removePageHide = null;
      if (readyState === 'pending') {
        settleReady('error', new ToggleError('CLOSED', 'Toggle client was closed before it was ready'));
      }
      await flushTelemetry();
      listeners.clear();
      changeListeners.clear();
      flagListeners.clear();
      readyListeners.clear();
      errorListeners.clear();
    },
  };
  // Typed and untyped clients share one runtime; `F` only narrows the static types.
  return client as unknown as ToggleClient<F>;
}
