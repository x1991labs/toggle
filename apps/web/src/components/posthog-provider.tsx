'use client';

import { Suspense, useEffect, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import posthog from 'posthog-js';

let initialized = false;

function ensurePostHogInitialized(): boolean {
  if (typeof window === 'undefined') return false;
  const key = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  if (!key) return false;
  if (!initialized) {
    posthog.init(key, {
      api_host: '/ingest',
      ui_host: process.env.NEXT_PUBLIC_POSTHOG_UI_HOST?.trim() || 'https://us.posthog.com',
      person_profiles: 'identified_only',
      capture_pageview: false,
      capture_pageleave: true,
    });
    initialized = true;
  }
  return true;
}

function PostHogPageView() {
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    if (!ensurePostHogInitialized()) return;
    if (!pathname) return;
    let url = window.origin + pathname;
    const qs = searchParams.toString();
    if (qs) url += `?${qs}`;
    posthog.capture('$pageview', { $current_url: url });
  }, [pathname, searchParams]);

  return null;
}

export function identifyPostHogWorkspace(me: {
  mode: 'clerk' | 'local';
  user: { id: string; email: string; name: string };
  org: { id: string; slug: string; name: string; plan: { id: string; name: string } } | null;
  role: string | null;
}): void {
  if (!ensurePostHogInitialized()) return;
  posthog.identify(me.user.id, {
    email: me.user.email,
    name: me.user.name,
    role: me.role ?? 'member',
    auth_mode: me.mode,
    product: 'toggle',
  });
  if (me.org) {
    posthog.group('organization', me.org.id, {
      slug: me.org.slug,
      name: me.org.name,
      plan: me.org.plan.id,
    });
  }
}

export function resetPostHogWorkspace(): void {
  if (!ensurePostHogInitialized()) return;
  posthog.reset();
}

export function PostHogProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    ensurePostHogInitialized();
  }, []);

  return (
    <>
      <Suspense fallback={null}>
        <PostHogPageView />
      </Suspense>
      {children}
    </>
  );
}
