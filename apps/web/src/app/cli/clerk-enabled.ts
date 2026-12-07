/** Whether the deployment signs people in with Clerk, decided the same way as the workspace layout. */
export function clerkEnabled(): boolean {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim();
  const mode = process.env.TOGGLE_AUTH?.trim().toLowerCase();
  return Boolean(publishableKey) && (mode ? mode === 'clerk' : true);
}
