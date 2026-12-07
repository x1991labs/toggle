import { randomBytes } from 'node:crypto';

let isolateToken: string | null = null;

export function internalToken(): string {
  isolateToken ??= randomBytes(24).toString('hex');
  return isolateToken;
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}
