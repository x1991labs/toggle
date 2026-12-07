import { ApiClient, ApiError, ToggleError } from './api.ts';

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export interface DeviceToken {
  token: string;
  org: { slug: string; name: string };
  role: string;
}

export interface DeviceLoginHooks {
  /** Called once with the code to show and the URL to open. */
  onCode: (start: DeviceStart) => void | Promise<void>;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
}

/** OAuth-style device authorisation: show a code, then poll until the browser approves it. */
export async function deviceLogin(api: ApiClient, clientName: string, hooks: DeviceLoginHooks): Promise<DeviceToken> {
  const now = hooks.now ?? Date.now;
  const start = await api.post<DeviceStart>('/api/cli/device', { clientName }, { bearer: false });
  if (!start?.deviceCode || !start.userCode || !start.verificationUrl) {
    throw new ToggleError('The server did not return a login code. Check --base-url.', 'bad_response');
  }
  await hooks.onCode(start);
  const deadline = now() + Math.max(1, start.expiresIn || 600) * 1000;
  let intervalMs = Math.max(1, start.interval || 5) * 1000;

  for (;;) {
    await hooks.sleep(intervalMs);
    if (now() > deadline) {
      throw new ToggleError('The login code expired before it was approved. Run "toggle login" again.', 'expired_token');
    }
    try {
      const res = await api.post<DeviceToken>('/api/cli/token', { deviceCode: start.deviceCode }, { bearer: false });
      if (!res?.token) throw new ToggleError('The server approved the login but sent no token.', 'bad_response');
      return res;
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === 'authorization_pending') continue;
      if (err.code === 'slow_down') {
        intervalMs += 5000;
        continue;
      }
      if (err.status === 429) {
        intervalMs = Math.max(intervalMs, (err.retryAfter ?? 5) * 1000);
        continue;
      }
      if (err.code === 'access_denied') {
        throw new ToggleError('The login was denied in the browser. Run "toggle login" to try again.', 'access_denied');
      }
      if (err.code === 'expired_token' || err.status === 410) {
        throw new ToggleError('The login code expired before it was approved. Run "toggle login" again.', 'expired_token');
      }
      throw err;
    }
  }
}
