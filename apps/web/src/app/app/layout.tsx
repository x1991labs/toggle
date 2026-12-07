import type { ReactNode } from 'react';
import { clerkAppearance } from '@/lib/clerk-appearance';
import { ClerkProvider } from '@clerk/nextjs';
import { WorkspaceShell } from './workspace-shell';

export const dynamic = 'force-dynamic';

export default function AppLayout({ children }: { children: ReactNode }) {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  const mode = process.env.TOGGLE_AUTH?.trim().toLowerCase();
  const useClerk = mode ? mode === 'clerk' : Boolean(publishableKey);

  if (useClerk && publishableKey) {
    return (
      <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance}>
        <WorkspaceShell clerkEnabled>{children}</WorkspaceShell>
      </ClerkProvider>
    );
  }

  return <WorkspaceShell clerkEnabled={false}>{children}</WorkspaceShell>;
}
