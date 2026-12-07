import { config } from '@/server/env.ts';
import { route } from '@/server/http.ts';

export const GET = route(
  async () => ({
    ok: true,
    product: 'toggle',
    gates: config.gates,
  }),
  { csrf: false },
);
