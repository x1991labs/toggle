import { clerkMiddleware } from '@clerk/nextjs/server';
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { signUpRedirect } from './server/gates';

const clerk = clerkMiddleware();

function clerkEnabled(): boolean {
  const mode = process.env.TOGGLE_AUTH?.trim().toLowerCase();
  return mode ? mode === 'clerk' : Boolean(process.env.CLERK_SECRET_KEY);
}

export default function proxy(request: NextRequest, event: NextFetchEvent) {
  const redirect = signUpRedirect(request.nextUrl.pathname, process.env);
  if (redirect) return NextResponse.redirect(new URL(redirect, request.url));
  return clerkEnabled() ? clerk(request, event) : NextResponse.next();
}

export const config = {
  matcher: [
    '/app/:path*',
    '/cli/:path*',
    '/sign-in/:path*',
    '/sign-up/:path*',
    '/(api|trpc)((?!/v1/sdk/|/stripe/webhook|/clerk/webhook|/internal/|/health).*)',
  ],
};
