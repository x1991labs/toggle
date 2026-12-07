export interface IdentitySession {
  userId: string;
  org: { id: string; slug: string | null; role: string } | null;
  loadUser: () => Promise<{ email: string; name: string }>;
  loadOrg: () => Promise<{ name: string; slug: string | null }>;
}

export interface IdentityProvider {
  name: 'clerk' | 'local';
  authenticate(req: Request): Promise<IdentitySession | null>;
}
