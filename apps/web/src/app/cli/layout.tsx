import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { clerkAppearance } from '@/lib/clerk-appearance';
import { clerkEnabled } from './clerk-enabled';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Sign in to the Toggle CLI',
  robots: { index: false, follow: false },
};

export default function CliLayout({ children }: { children: ReactNode }) {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  if (clerkEnabled() && publishableKey) {
    return (
      <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance}>
        {children}
      </ClerkProvider>
    );
  }
  return <>{children}</>;
}
