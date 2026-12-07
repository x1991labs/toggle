import Link from 'next/link';
import { BrandMark } from '@/components/site-header';
import { clerkAppearance } from '@/lib/clerk-appearance';
import { ClerkProvider, SignUp } from '@clerk/nextjs';
import { redirect } from 'next/navigation';

export default function SignUpPage() {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  const mode = process.env.TOGGLE_AUTH?.trim().toLowerCase();
  const useClerk = mode ? mode === 'clerk' : Boolean(publishableKey);

  if (useClerk && publishableKey) {
    return (
      <ClerkProvider publishableKey={publishableKey} appearance={clerkAppearance}>
        <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-6 bg-bg px-5 py-12">
          <Link href="/" aria-label="Toggle home" className="text-md">
            <BrandMark />
          </Link>
          <SignUp fallbackRedirectUrl="/app" signInUrl="/sign-in" />
        </main>
      </ClerkProvider>
    );
  }

  redirect('/sign-in');
}
