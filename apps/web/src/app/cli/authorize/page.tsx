import { clerkEnabled } from '../clerk-enabled';
import { AuthorizeCli } from './authorize-cli';

export default async function CliAuthorizePage({ searchParams }: { searchParams: Promise<{ code?: string | string[] }> }) {
  const { code } = await searchParams;
  return <AuthorizeCli code={typeof code === 'string' ? code : ''} clerkEnabled={clerkEnabled()} />;
}
