import { requireAuth, requireEnvironment, requireFlag } from '@/server/access.ts';
import { COPY_FIELDS, copyFlagTargeting, previewCopy, type CopyInclude } from '@/server/flag-copy.ts';
import { copySchema } from '@/server/flag-schemas.ts';
import { badRequest } from '@/server/errors.ts';
import { parse, readJson, route } from '@/server/http.ts';

type Params = { org: string; project: string; flag: string };

/** `include=enabled,rules` limits the preview to those parts; omitted means everything. */
function includeFromQuery(raw: string | null): CopyInclude | undefined {
  if (raw === null || raw.trim() === '') return undefined;
  const wanted = new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
  for (const w of wanted) {
    if (!(COPY_FIELDS as readonly string[]).includes(w)) {
      throw badRequest(`Unknown part "${w}". Use any of: ${COPY_FIELDS.join(', ')}`);
    }
  }
  return Object.fromEntries(COPY_FIELDS.map((f) => [f, wanted.has(f)]));
}

/** Preview: what copying `from` into `to` would change, without changing anything. */
export const GET = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const flagAccess = await requireFlag(auth, params.org, params.project, params.flag, 'viewer');
  const search = new URL(req.url).searchParams;
  const fromKey = search.get('from');
  const toKey = search.get('to');
  if (!fromKey || !toKey) throw badRequest('Pass ?from=<environment>&to=<environment>');
  const [from, to] = await Promise.all([
    requireEnvironment(auth, params.org, params.project, fromKey, 'viewer'),
    requireEnvironment(auth, params.org, params.project, toKey, 'viewer'),
  ]);
  const { source: _source, ...preview } = await previewCopy(flagAccess, from, to, includeFromQuery(search.get('include')));
  return preview;
});

export const POST = route(async (req, params: Params) => {
  const auth = await requireAuth(req);
  const flagAccess = await requireFlag(auth, params.org, params.project, params.flag, 'member');
  const body = parse(copySchema, await readJson(req));
  const [from, to] = await Promise.all([
    requireEnvironment(auth, params.org, params.project, body.from, 'viewer'),
    requireEnvironment(auth, params.org, params.project, body.to, 'member'),
  ]);
  return copyFlagTargeting(auth, flagAccess, from, to, { include: body.include, confirm: body.confirm });
});
