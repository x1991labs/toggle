'use client';

import { useState, type ReactNode } from 'react';
import type { EvaluationContext, RulesetV1 } from '@x1991/toggle-engine';
import { createToggleClient, type ToggleClientOptions } from './client.ts';
import { ToggleProvider } from './react.tsx';

export interface ToggleNextProviderProps {
  /**
   * A client SDK key (`tgl_cli_...`). It is sent to the browser, so server keys
   * (`tgl_srv_...`) are refused. Optional with `offline` options.
   */
  sdkKey?: string;
  baseUrl?: string;
  /** The result of `getToggleSnapshot()` from a Server Component. */
  bootstrap?: RulesetV1 | null;
  /** Evaluation context for hooks below this provider. */
  context?: EvaluationContext;
  /** Any other client options (streaming, signingPublicKey, logger, ...). */
  options?: Omit<ToggleClientOptions, 'sdkKey' | 'baseUrl' | 'bootstrap' | 'context'>;
  children: ReactNode;
}

/**
 * Creates one browser client for the page and provides it to hooks. Server
 * rendering uses `bootstrap` only (no network), so the HTML and hydration agree.
 */
export function ToggleNextProvider({ sdkKey, baseUrl, bootstrap, context, options, children }: ToggleNextProviderProps) {
  if (sdkKey?.startsWith('tgl_srv_')) {
    throw new Error(
      'ToggleNextProvider runs in the browser, so it needs a client SDK key (tgl_cli_...). Never pass a server key to it.',
    );
  }
  const [client] = useState(() =>
    createToggleClient({
      ...options,
      ...(sdkKey ? { sdkKey } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(bootstrap ? { bootstrap } : {}),
      ...(context ? { context } : {}),
      // While rendering on the server, never start polling or streaming.
      ...(typeof window === 'undefined' ? { offline: true } : {}),
    }),
  );
  return (
    <ToggleProvider client={client} bootstrap={bootstrap ?? null} {...(context ? { context } : {})}>
      {children}
    </ToggleProvider>
  );
}
