/*
 * OpenAPI pieces for the management API (everything under /api/orgs/{org}/...),
 * API tokens, whoami and the CLI device login. buildOpenApiSpec in
 * agent-docs.ts merges these in. Keep in step with the route files under
 * src/app/api/orgs, src/app/api/cli and src/app/api/v1/whoami.
 */

type Json = Record<string, unknown>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const resp = (name: string) => ({ $ref: `#/components/responses/${name}` });
const jsonBody = (schema: Json, required = true) => ({ required, content: { 'application/json': { schema } } });
const ok = (description: string, schema: Json) => ({ description, content: { 'application/json': { schema } } });
const obj = (properties: Json, required: string[] = Object.keys(properties)) => ({ type: 'object', required, properties });
const str = { type: 'string' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const ms = { type: 'integer', description: 'Unix epoch milliseconds' };
const nullable = (schema: Json) => ({ anyOf: [schema, { type: 'null' }] });
const OK = ok('Done.', obj({ ok: { type: 'boolean', const: true } }));

const pathParam = (name: string, description: string) => ({ name, in: 'path', required: true, schema: str, description });
const queryParam = (name: string, schema: Json, description: string) => ({ name, in: 'query', required: false, schema, description });

const P = {
  org: pathParam('org', 'Organisation slug or id. A token only ever sees its own org; any other answers 404.'),
  project: pathParam('project', 'Project slug or id'),
  env: pathParam('env', 'Environment key or id'),
  flag: pathParam('flag', 'Flag key or id'),
  segment: pathParam('segment', 'Segment key or id'),
  keyId: pathParam('keyId', 'SDK key id'),
  userId: pathParam('userId', 'User id'),
  tokenId: pathParam('tokenId', 'API token id'),
  schedule: pathParam('schedule', 'Scheduled change id'),
  plan: pathParam('plan', 'Rollout plan id'),
  integration: pathParam('integration', 'Integration id'),
  delivery: pathParam('delivery', 'Delivery id'),
};

/** Error statuses every management operation can return. */
const COMMON_ERRORS = {
  '400': resp('BadRequest'),
  '401': resp('Unauthorized'),
  '403': resp('Forbidden'),
  '404': resp('NotFound'),
  '409': resp('Conflict'),
  '429': resp('RateLimited'),
  '503': resp('Unavailable'),
};

const op = (summary: string, role: string, responses: Json, extra: Json = {}) => ({
  summary,
  description: `Needs role: ${role}.`,
  security: [{ ApiToken: [] }],
  ...extra,
  responses: { ...responses, ...COMMON_ERRORS },
});

const variation = obj({ key: str, value: {}, name: str, description: str }, ['key', 'value']);
const serve = {
  oneOf: [
    obj({ kind: { const: 'variation' }, variation: str }),
    obj(
      {
        kind: { const: 'rollout' },
        bucketBy: str,
        weights: { type: 'array', items: obj({ variation: str, weight: { type: 'integer', minimum: 0, maximum: 100000 } }) },
      },
      ['kind', 'weights'],
    ),
  ],
};
const clause = obj(
  {
    attribute: str,
    operator: {
      enum: [
        'eq', 'neq', 'in', 'not_in', 'contains', 'starts_with', 'ends_with', 'gt', 'gte', 'lt', 'lte',
        'semver_eq', 'semver_gt', 'semver_gte', 'semver_lt', 'semver_lte', 'segment_match', 'not_segment_match', 'exists',
      ],
    },
    values: { type: 'array', items: {} },
    negate: bool,
  },
  ['attribute', 'operator', 'values'],
);
const rule = obj({ id: str, description: str, clauses: { type: 'array', items: clause }, serve }, ['id', 'clauses', 'serve']);
const targeting = {
  enabled: bool,
  offVariation: str,
  defaultServe: serve,
  targets: { type: 'object', additionalProperties: { type: 'array', items: str }, description: 'variation key -> context keys' },
  rules: { type: 'array', items: rule },
  prerequisites: { type: 'array', items: obj({ flagKey: str, variation: str }) },
};
const segmentRule = obj({ id: str, clauses: { type: 'array', items: clause } });
const segmentInput = {
  name: str,
  description: str,
  includedKeys: { type: 'array', items: str },
  excludedKeys: { type: 'array', items: str },
  rules: { type: 'array', items: segmentRule },
};
const scheduledChange = {
  oneOf: [
    obj({ kind: { const: 'draft' }, draft: obj(targeting, []) }),
    obj({ kind: { const: 'turn_on' } }),
    obj({ kind: { const: 'turn_off' } }),
    obj({ kind: { const: 'rollout' }, percentage: { type: 'integer', minimum: 0, maximum: 100 } }),
  ],
};
const role = { enum: ['viewer', 'member', 'admin'] };
const integrationEvents = { type: 'array', minItems: 1, maxItems: 4, items: { enum: ['all', 'flags', 'segments', 'environments'] } };
const evalContext = obj({ key: str, kind: str, attributes: { type: 'object', additionalProperties: true } }, ['key']);

const schemas: Json = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', description: 'Stable machine-readable code, e.g. not_found, forbidden, rate_limited' },
          message: { type: 'string', description: 'What went wrong and how to fix it, for people' },
          issues: { type: 'array', items: obj({ path: str, message: str }), description: 'Validation problems (400 only)' },
          retryAfterSeconds: { type: 'integer', description: '429 only' },
        },
        additionalProperties: true,
      },
    },
  },
  Role: role,
  Project: obj({ id: str, org_id: str, slug: str, name: str, description: str, archived_at: nullable(ms), created_at: ms, updated_at: ms }),
  ProjectListItem: obj({ id: str, slug: str, name: str, description: str, flag_count: int, env_count: int, archived_at: nullable(ms), created_at: ms, updated_at: ms }),
  Environment: obj({
    id: str, org_id: str, project_id: str, key: str, name: str, is_protected: bool, sort_order: int,
    requires_review: { type: 'boolean', description: '"Changes need a review" is switched on (stored setting).' },
    reviewEnforced: { type: 'boolean', description: 'The setting applies now: it is on and the plan includes change approvals (Team).' },
    ruleset_version: int, signing_public_key: nullable(str), created_at: ms, updated_at: ms,
  }, ['id', 'key', 'name', 'is_protected', 'ruleset_version']),
  SdkKey: obj({ id: str, environment_id: str, kind: { enum: ['server', 'client'] }, label: str, key_prefix: str, last_used_at: nullable(ms), revoked_at: nullable(ms), created_at: ms }),
  Flag: obj({
    id: str, key: str, name: str, description: str, value_type: { enum: ['boolean', 'string', 'number', 'json'] },
    variations: { type: 'array', items: variation }, client_side_available: bool, tags: { type: 'array', items: str },
    temporary: bool, archived_at: nullable(ms), created_at: ms, updated_at: ms,
  }, ['id', 'key', 'name', 'value_type', 'variations']),
  FlagConfig: obj({
    flag_id: str, environment_id: str, env_key: str, enabled: bool, off_variation: str, default_serve: serve,
    targets: { type: 'object', additionalProperties: { type: 'array', items: str } }, rules: { type: 'array', items: rule },
    prerequisites: { type: 'array', items: obj({ flagKey: str, variation: str }) }, version: int, updated_at: ms,
  }, ['flag_id', 'environment_id', 'enabled', 'off_variation', 'default_serve', 'version']),
  FlagDetail: obj({ flag: ref('Flag'), configs: { type: 'array', items: ref('FlagConfig') } }),
  FlagListItem: { allOf: [ref('Flag'), obj({ config: nullable(ref('FlagConfig')) })] },
  Segment: obj({
    id: str, environment_id: str, key: str, name: str, description: str, included_keys: { type: 'array', items: str },
    excluded_keys: { type: 'array', items: str }, rules: { type: 'array', items: segmentRule }, version: int, updated_at: ms,
  }, ['id', 'key', 'name']),
  Member: obj({ userId: str, email: str, name: str, providerRole: str, overrideRole: nullable(role), effectiveRole: role }),
  AuditEvent: obj({
    id: str, project_id: nullable(str), environment_id: nullable(str), actor_id: str, actor_email: str, action: str,
    resource_type: str, resource_id: str, summary: str, before_json: {}, after_json: {}, created_at: ms,
  }, ['id', 'actor_id', 'action', 'resource_type', 'resource_id', 'summary', 'created_at']),
  Schedule: obj({
    id: str, envKey: str, envName: str, kind: { enum: ['draft', 'turn_on', 'turn_off', 'rollout'] }, summary: str, runAt: ms,
    status: { enum: ['pending', 'running', 'applied', 'cancelled', 'failed'] }, createdByEmail: str, createdAt: ms,
    appliedAt: nullable(ms), error: nullable(str), change: scheduledChange,
  }, ['id', 'envKey', 'kind', 'runAt', 'status']),
  RolloutPlan: obj({
    id: str,
    flagKey: str,
    environment: obj({ key: str, name: str }),
    variation: { type: 'string', description: 'The variation being rolled out' },
    otherVariation: { type: 'string', description: 'What the rest of everyone else get' },
    status: { enum: ['running', 'paused', 'completed', 'cancelled'] },
    pausedReason: nullable(str),
    steps: {
      type: 'array',
      items: obj({
        percentage: { type: 'number', minimum: 0, maximum: 100 },
        at: ms,
        status: { enum: ['pending', 'applied', 'skipped', 'failed'] },
        appliedAt: nullable(ms),
        error: nullable(str),
      }, ['percentage', 'at', 'status', 'appliedAt']),
    },
    currentPercentage: nullable({ type: 'number' }),
    nextStepAt: { ...nullable(ms), description: 'When the next step applies, for a running plan' },
    createdBy: { type: 'string', description: 'Email of the person who planned it' },
    createdAt: ms,
    updatedAt: ms,
    finishedAt: nullable(ms),
  }, ['id', 'environment', 'variation', 'status', 'pausedReason', 'steps', 'createdBy', 'createdAt', 'updatedAt']),
  BulkResult: obj({
    action: { enum: ['enable', 'disable', 'archive', 'restore'] },
    environment: nullable(str),
    results: { type: 'array', items: obj({ key: str, status: { enum: ['updated', 'unchanged', 'not_found', 'quota_exceeded'] }, message: str }, ['key', 'status']) },
    updated: int,
    rulesetVersions: { type: 'object', additionalProperties: true },
  }, ['action', 'results', 'updated']),
  Integration: obj({
    id: str, kind: { enum: ['webhook', 'slack'] }, description: str, url: str, secret_prefix: nullable(str),
    events: integrationEvents, project_id: nullable(str), enabled: bool, disabled_reason: nullable({ enum: ['manual', 'failures'] }),
    disabled_at: nullable(ms), consecutive_failures: int, last_delivery_at: nullable(ms), last_success_at: nullable(ms),
    created_at: ms, updated_at: ms,
  }, ['id', 'kind', 'url', 'events', 'enabled']),
  Delivery: obj({
    id: str, integration_id: str, event_id: str, event_type: str, summary: str,
    status: { enum: ['pending', 'succeeded', 'retrying', 'failed'] }, attempts: int, response_status: nullable(int),
    response_body: nullable(str), duration_ms: nullable(int), error: nullable(str), next_attempt_at: nullable(ms),
    manual: bool, created_at: ms, updated_at: ms,
  }, ['id', 'event_type', 'status', 'attempts', 'created_at']),
  ApiToken: obj({
    id: str, kind: { enum: ['personal', 'service'] }, name: str,
    role: { ...nullable(role), description: 'Fixed role of a service token; null for personal tokens, which act with the owner’s current role' },
    token_prefix: { type: 'string', description: 'First 16 characters, for recognising a token' },
    user_id: nullable(str), user_email: nullable(str), user_name: nullable(str),
    created_by: str, created_at: ms, last_used_at: nullable(ms), expires_at: nullable(ms),
  }),
  Whoami: obj({
    kind: { enum: ['personal', 'service', 'session'] },
    org: obj({ slug: str, name: str }),
    role,
    user: obj({ id: str, email: str, name: str }),
    tokenName: nullable(str),
  }, ['kind', 'org', 'role', 'tokenName']),
};

const errorResponse = (description: string, headers?: Json) => ({
  description,
  ...(headers ? { headers } : {}),
  content: { 'application/json': { schema: ref('Error') } },
});

const responses: Json = {
  BadRequest: errorResponse('The request body or query is invalid. `error.issues` lists each problem.'),
  Unauthorized: errorResponse('Missing, invalid, expired or revoked token (or no session).'),
  Forbidden: errorResponse('Your role does not allow this (code `forbidden`), or a cookie request failed the same-origin check (`csrf_failed`).'),
  NotFound: errorResponse('Not found, or not in the token’s org.'),
  Conflict: errorResponse('Already exists (`conflict`), or no organisation selected (`organization_required`).'),
  RateLimited: errorResponse('Too many requests. Wait `Retry-After` seconds.', {
    'Retry-After': { description: 'Seconds to wait before retrying', schema: int },
  }),
  Unavailable: errorResponse('The feature is switched off on this deployment or a dependency is down.'),
};

const headers: Json = {
  QuotaWarning: {
    description:
      'Present when a Free or Pro org is past its monthly evaluation soft limit. Value: `monthly-evaluation-soft-limit-exceeded`. Delivery keeps working. Team bills evaluations above its allowance instead, so it never gets this header.',
    schema: { type: 'string', enum: ['monthly-evaluation-soft-limit-exceeded'] },
  },
};

const ORG = '/api/orgs/{org}';
const PRJ = `${ORG}/projects/{project}`;
const ENV = `${PRJ}/environments/{env}`;
const FLAG = `${PRJ}/flags/{flag}`;

const paths: Json = {
  '/api/v1/whoami': {
    get: {
      summary: 'Who this token acts as',
      description: 'Returns the token kind, its org, the role it acts with now, and the token name. `user` is absent for service tokens.',
      security: [{ ApiToken: [] }],
      responses: { '200': ok('The caller.', ref('Whoami')), '401': resp('Unauthorized'), '429': resp('RateLimited') },
    },
  },
  '/api/cli/device': {
    post: {
      summary: 'Start a CLI sign-in (device authorization)',
      description: 'No credentials. Show `userCode` to the user and open `verificationUrl`; then poll /api/cli/token every `interval` seconds.',
      security: [],
      requestBody: jsonBody(obj({ clientName: { type: 'string', maxLength: 80, description: 'Shown on the approval page, e.g. the hostname' } }, []), false),
      responses: {
        '200': ok('A new device code.', obj({
          deviceCode: str,
          userCode: { type: 'string', pattern: '^[A-Z]{4}-[A-Z]{4}$' },
          verificationUrl: { type: 'string', format: 'uri' },
          expiresIn: { type: 'integer', const: 600 },
          interval: { type: 'integer', const: 2 },
        })),
        '429': resp('RateLimited'),
      },
    },
  },
  '/api/cli/token': {
    post: {
      summary: 'Collect the token for an approved CLI sign-in',
      description: 'Poll until approved. The token is returned exactly once; later polls answer 410.',
      security: [],
      requestBody: jsonBody(obj({ deviceCode: str })),
      responses: {
        '200': ok('Approved. A personal API token for the approving user.', obj({ token: { type: 'string', description: 'tgl_pat_...' }, org: obj({ slug: str, name: str }), role })),
        '400': resp('BadRequest'),
        '403': errorResponse('`access_denied`: the user denied the sign-in.'),
        '410': errorResponse('`expired_token`: the code expired (10 minutes) or was already used.'),
        '428': errorResponse('`authorization_pending`: not approved yet; poll again after `interval` seconds.'),
        '429': resp('RateLimited'),
      },
    },
  },
  [`${ORG}/tokens`]: {
    parameters: [P.org],
    get: op('List API tokens', 'viewer (admins see every token; others see their own personal tokens)', {
      '200': ok('Live tokens, newest first. Revoked and expired tokens are left out.', obj({ tokens: { type: 'array', items: ref('ApiToken') } })),
    }),
    post: op('Create an API token', 'viewer for personal tokens, admin for service tokens', {
      '201': ok('Created. `secret` is shown only in this response.', obj({ token: ref('ApiToken'), secret: { type: 'string', description: 'tgl_pat_... or tgl_svc_...' } })),
    }, {
      requestBody: jsonBody({
        oneOf: [
          { ...obj({ kind: { const: 'personal' }, name: { type: 'string', maxLength: 80 }, expiresInDays: nullable({ type: 'integer', minimum: 1, maximum: 3650 }) }, ['kind', 'name']), additionalProperties: false },
          { ...obj({ kind: { const: 'service' }, name: { type: 'string', maxLength: 80 }, role, expiresInDays: nullable({ type: 'integer', minimum: 1, maximum: 3650 }) }, ['kind', 'name', 'role']), additionalProperties: false },
        ],
      }),
    }),
  },
  [`${ORG}/tokens/{tokenId}`]: {
    parameters: [P.org, P.tokenId],
    delete: op('Revoke an API token', 'owner of a personal token, or admin', { '200': OK }),
  },
  [`${ORG}/projects`]: {
    parameters: [P.org],
    get: op('List projects', 'viewer', { '200': ok('Active projects, oldest first.', obj({ projects: { type: 'array', items: ref('ProjectListItem') } })) }),
    post: op('Create a project', 'member', { '200': ok('Created, with development and production environments.', obj({ project: ref('Project') })) }, {
      requestBody: jsonBody(obj({ name: str, slug: str, description: str }, ['name'])),
    }),
  },
  [PRJ]: {
    parameters: [P.org, P.project],
    get: op('Get a project', 'viewer', { '200': ok('The project.', obj({ project: ref('Project') })) }),
    patch: op('Update a project', 'admin', { '200': ok('Updated.', obj({ project: ref('Project') })) }, {
      requestBody: jsonBody(obj({ name: str, description: str }, [])),
    }),
    delete: op('Archive a project', 'admin', { '200': OK }),
  },
  [`${PRJ}/restore`]: {
    parameters: [P.org, P.project],
    post: op('Restore an archived project', 'admin', { '200': ok('Restored.', obj({ project: ref('Project') })) }),
  },
  [`${PRJ}/environments`]: {
    parameters: [P.org, P.project],
    get: op('List environments', 'viewer', { '200': ok('Environments in order.', obj({ environments: { type: 'array', items: ref('Environment') } })) }),
    post: op('Create an environment', 'admin', { '200': ok('Created.', obj({ environment: ref('Environment') })) }, {
      requestBody: jsonBody(obj({ key: str, name: str, isProtected: bool }, ['key', 'name'])),
    }),
  },
  [ENV]: {
    parameters: [P.org, P.project, P.env],
    get: op('Get an environment', 'viewer', { '200': ok('The environment.', obj({ environment: ref('Environment') })) }),
    patch: op('Update an environment', 'admin', { '200': ok('Updated.', obj({ environment: ref('Environment') })) }, {
      requestBody: jsonBody(obj({ name: str, isProtected: bool, requiresReview: { type: 'boolean', description: 'Changes need a review. Turning it on needs the Team plan.' } }, [])),
    }),
    delete: op('Delete an environment, its SDK keys and flag configs', 'admin', {
      '200': ok('Deleted.', obj({ deleted: { type: 'boolean', const: true }, removedKeys: int, removedConfigs: int })),
    }, {
      requestBody: jsonBody(
        obj({ confirm: { type: 'string', description: 'The environment key typed back; required for production and protected environments' } }, []),
        false,
      ),
    }),
  },
  [`${ENV}/keys`]: {
    parameters: [P.org, P.project, P.env],
    get: op('List SDK keys', 'viewer', { '200': ok('Keys, newest first (secrets are never returned).', obj({ keys: { type: 'array', items: ref('SdkKey') } })) }),
    post: op('Create an SDK key', 'admin', { '200': ok('Created. `secret` is shown only in this response.', obj({ key: ref('SdkKey'), secret: str })) }, {
      requestBody: jsonBody(obj({ kind: { enum: ['server', 'client'] }, label: { type: 'string', maxLength: 80 } })),
    }),
  },
  [`${ENV}/keys/{keyId}`]: {
    parameters: [P.org, P.project, P.env, P.keyId],
    delete: op('Revoke an SDK key', 'admin', { '200': OK }),
  },
  [`${ENV}/segments`]: {
    parameters: [P.org, P.project, P.env],
    get: op('List segments', 'viewer', { '200': ok('Segments by key.', obj({ segments: { type: 'array', items: ref('Segment') } })) }),
    post: op('Create a segment', 'member (admin in protected environments)', { '200': ok('Created.', obj({ segment: ref('Segment') })) }, {
      requestBody: jsonBody(obj({ key: str, ...segmentInput }, ['key', 'name'])),
    }),
  },
  [`${ENV}/segments/{segment}`]: {
    parameters: [P.org, P.project, P.env, P.segment],
    patch: op('Update a segment', 'member (admin in protected environments)', { '200': ok('Updated.', obj({ segment: ref('Segment') })) }, {
      requestBody: jsonBody(obj(segmentInput, [])),
    }),
    delete: op('Delete a segment', 'member (admin in protected environments)', { '200': OK }),
  },
  [`${ENV}/evaluate`]: {
    parameters: [P.org, P.project, P.env],
    post: op('Evaluate flags for a test context (debugger)', 'viewer', {
      '200': ok('One flag’s result (with `flagKey`) or every flag’s.', { type: 'object', properties: { rulesetVersion: int, draft: bool, result: {}, flags: { type: 'object', additionalProperties: true } } }),
    }, {
      requestBody: jsonBody(obj({ flagKey: str, defaultValue: {}, draft: obj(targeting, []), context: evalContext }, ['context'])),
    }),
  },
  [`${PRJ}/flags`]: {
    parameters: [
      P.org,
      P.project,
      queryParam('env', str, 'Include each flag’s config in this environment'),
      queryParam('archived', { enum: ['true', 'false'] }, 'List archived flags instead'),
      queryParam('q', str, 'Search key, name and description'),
      queryParam('state', { enum: ['on', 'off'] }, 'Only flags on/off in `env` (needs `env`)'),
      queryParam('tag', str, 'Only flags with this tag'),
      queryParam('type', { enum: ['boolean', 'string', 'number', 'json'] }, 'Only flags of this type'),
      queryParam('limit', { type: 'integer', minimum: 1, maximum: 200 }, 'Page size (default 50 when paginating)'),
      queryParam('cursor', str, '`nextCursor` from the previous page'),
    ],
    get: op('List flags (paginated)', 'viewer', {
      '200': ok('Newest first. Pass `nextCursor` back as `cursor` until it is null. Without `limit`/`cursor` up to 500 flags come back.', obj({
        flags: { type: 'array', items: ref('FlagListItem') }, nextCursor: nullable(str), total: int,
      })),
    }),
    post: op('Create a flag', 'member', { '201': ok('Created, with a config in every environment.', ref('FlagDetail')) }, {
      requestBody: jsonBody(obj({
        key: { type: 'string', maxLength: 64 }, name: str, description: str,
        valueType: { enum: ['boolean', 'string', 'number', 'json'] }, variations: { type: 'array', minItems: 2, items: variation },
        clientSideAvailable: bool, tags: { type: 'array', items: str }, temporary: bool,
      }, ['key', 'name', 'valueType'])),
    }),
  },
  [`${PRJ}/flags/bulk`]: {
    parameters: [P.org, P.project],
    post: op('Turn many flags on/off, or archive/restore them', 'member for enable/disable (admin in protected environments), admin for archive/restore', {
      '200': ok('A result per key.', ref('BulkResult')),
    }, {
      requestBody: jsonBody(obj({ action: { enum: ['enable', 'disable', 'archive', 'restore'] }, env: str, keys: { type: 'array', minItems: 1, maxItems: 100, items: str } }, ['action', 'keys'])),
    }),
  },
  [`${PRJ}/flags/stale`]: {
    parameters: [P.org, P.project, queryParam('days', { type: 'integer', minimum: 1, maximum: 365, default: 30 }, 'Look-back window')],
    get: op('Flags that look ready to remove from code', 'viewer', {
      '200': ok('Candidates with reasons.', { type: 'object', properties: { days: int, telemetry: {}, flags: { type: 'array', items: { type: 'object', additionalProperties: true } } } }),
    }),
  },
  [FLAG]: {
    parameters: [P.org, P.project, P.flag],
    get: op('Get a flag with its config in every environment', 'viewer', { '200': ok('The flag.', ref('FlagDetail')) }),
    patch: op('Update flag details', 'member', { '200': ok('Updated.', obj({ flag: ref('Flag') })) }, {
      requestBody: jsonBody(obj({ name: str, description: str, variations: { type: 'array', minItems: 2, items: variation }, clientSideAvailable: bool, tags: { type: 'array', items: str }, temporary: bool }, [])),
    }),
    delete: op('Archive a flag', 'admin', { '200': OK }),
  },
  [`${FLAG}/restore`]: {
    parameters: [P.org, P.project, P.flag],
    post: op('Restore an archived flag', 'admin', { '200': ok('The restored flag.', ref('FlagDetail')) }),
  },
  [`${FLAG}/environments/{env}`]: {
    parameters: [P.org, P.project, P.flag, P.env],
    put: op('Change targeting in one environment and publish', 'member (admin in protected environments)', {
      '200': ok('Saved and published.', obj({ config: ref('FlagConfig'), rulesetVersion: int })),
    }, {
      requestBody: jsonBody({ ...obj({ ...targeting, rotateSalt: bool }, []), description: 'Only the fields you send change.' }),
    }),
  },
  [`${FLAG}/copy`]: {
    parameters: [P.org, P.project, P.flag],
    get: op('Preview copying targeting between environments', 'viewer', {
      '200': ok('What would change.', { type: 'object', additionalProperties: true }),
    }, {
      parameters: [
        { name: 'from', in: 'query', required: true, schema: str },
        { name: 'to', in: 'query', required: true, schema: str },
        queryParam('include', str, 'Comma list of: enabled, offVariation, targets, rules, defaultServe, prerequisites'),
      ],
    }),
    post: op('Copy targeting between environments', 'member on the target (admin if protected)', {
      '200': ok('The preview plus `copied` and `rulesetVersion`.', { type: 'object', additionalProperties: true }),
    }, {
      requestBody: jsonBody(obj({
        from: str, to: str,
        include: obj({ enabled: bool, offVariation: bool, targets: bool, rules: bool, defaultServe: bool, prerequisites: bool }, []),
        confirm: { type: 'string', description: 'The target environment key, typed back, when it is protected' },
      }, ['from', 'to'])),
    }),
  },
  [`${FLAG}/schedules`]: {
    parameters: [P.org, P.project, P.flag],
    get: op('List scheduled changes', 'viewer', { '200': ok('Schedules.', obj({ schedules: { type: 'array', items: ref('Schedule') } })) }),
    post: op('Schedule a change', 'member (admin in protected environments)', { '201': ok('Scheduled.', obj({ schedule: ref('Schedule') })) }, {
      requestBody: jsonBody(obj({
        environment: str,
        runAt: { oneOf: [ms, { type: 'string', format: 'date-time', description: 'ISO 8601 with an offset' }] },
        change: scheduledChange,
      })),
    }),
  },
  [`${FLAG}/schedules/{schedule}`]: {
    parameters: [P.org, P.project, P.flag, P.schedule],
    delete: op('Cancel a scheduled change that has not run', 'member', { '200': ok('Cancelled.', obj({ schedule: ref('Schedule') })) }),
  },
  [`${FLAG}/rollout-plans`]: {
    parameters: [P.org, P.project, P.flag],
    get: op('List gradual rollout plans, newest first, finished ones included (up to 20)', 'viewer', {
      '200': ok('Plans.', obj({ plans: { type: 'array', items: ref('RolloutPlan') } })),
    }),
    post: op(
      'Plan a gradual rollout of "everyone else" in one environment',
      'member (admin in protected environments and environments that need review)',
      { '201': ok('Planned. A first step of "now" has already been applied.', ref('RolloutPlan')) },
      {
        description:
          'Needs role: member (admin in protected environments and environments that need review). Up to 10 steps; percentages may stay the same or go up; times must be in the future, increasing and at least 15 minutes apart. Only the first step may be "now". One running or paused plan per flag and environment (409 otherwise).',
        requestBody: jsonBody(obj({
          environment: str,
          variation: { type: 'string', description: 'Variation to roll out. Defaults to the true variation of a boolean flag; required for other flags.' },
          otherVariation: { type: 'string', description: 'What the rest get. Defaults to the false variation, else the off variation.' },
          steps: {
            type: 'array', minItems: 1, maxItems: 10,
            items: obj({
              percentage: { type: 'number', minimum: 0, maximum: 100 },
              at: { oneOf: [ms, { const: 'now' }] },
            }),
          },
        }, ['environment', 'steps'])),
      },
    ),
  },
  [`${FLAG}/rollout-plans/{plan}`]: {
    parameters: [P.org, P.project, P.flag, P.plan],
    delete: op('Cancel a rollout plan: remaining steps are skipped, applied ones stay', 'member (admin if protected)', {
      '200': ok('Cancelled.', ref('RolloutPlan')),
    }),
  },
  [`${FLAG}/rollout-plans/{plan}/pause`]: {
    parameters: [P.org, P.project, P.flag, P.plan],
    post: op('Pause a running rollout plan', 'member (admin if protected)', { '200': ok('Paused.', ref('RolloutPlan')) }),
  },
  [`${FLAG}/rollout-plans/{plan}/resume`]: {
    parameters: [P.org, P.project, P.flag, P.plan],
    post: op(
      'Resume a paused rollout plan. Remaining steps keep their times; overdue ones apply one at a time, 15 minutes apart',
      'member (admin if protected)',
      { '200': ok('Resumed.', ref('RolloutPlan')) },
    ),
  },
  [`${FLAG}/targeting-hints`]: {
    parameters: [P.org, P.project, P.flag],
    get: op('Attribute names and segments for writing rules', 'viewer', {
      '200': ok('Hints.', obj({ attributes: { type: 'array', items: str }, segments: { type: 'object', additionalProperties: { type: 'array', items: obj({ key: str, name: str }) } } })),
    }),
  },
  // Evaluation usage, read from counts-only SDK telemetry (flag key, variation key, UTC day, count).
  [`${FLAG}/usage`]: {
    parameters: [
      P.org, P.project, P.flag,
      { name: 'env', in: 'query', required: true, schema: str, description: 'Environment key or id, or `all` to sum every environment' },
      queryParam('days', { type: 'integer', minimum: 1, maximum: 90, default: 30 }, 'UTC days to return, ending today'),
    ],
    get: op('Daily evaluation counts for a flag, by variation', 'viewer', {
      '200': ok('Zero-filled days, oldest first. Counts for variations the flag no longer has are grouped under `other`.', obj({
        environment: obj({ key: str, name: str }),
        days: { type: 'array', items: obj({ date: { type: 'string', format: 'date' }, total: int, byVariation: { type: 'object', additionalProperties: int } }) },
        totals: obj({ today: int, last7: int, lastN: int, byVariation: { type: 'object', additionalProperties: int } }),
        lastEvaluatedDate: nullable({ type: 'string', format: 'date' }),
        variations: { type: 'array', items: obj({ key: str, name: str }) },
      })),
    }),
  },
  [`${PRJ}/usage`]: {
    parameters: [
      P.org, P.project,
      { name: 'env', in: 'query', required: true, schema: str, description: 'Environment key or id, or `all` to sum every environment' },
      queryParam('days', { type: 'integer', minimum: 1, maximum: 90, default: 7 }, 'Points in each sparkline, ending today'),
    ],
    get: op('Evaluation counts for every flag in a project', 'viewer', {
      '200': ok('One entry per active flag; `sparkline` is daily counts, oldest first.', obj({
        environment: obj({ key: str, name: str }),
        days: int,
        flags: { type: 'object', additionalProperties: obj({ last7: int, sparkline: { type: 'array', items: int } }) },
      })),
    }),
  },
  [`${ORG}/members`]: {
    parameters: [P.org],
    get: op('List members', 'viewer', { '200': ok('Members.', obj({ members: { type: 'array', items: ref('Member') } })) }),
  },
  [`${ORG}/members/{userId}`]: {
    parameters: [P.org, P.userId],
    patch: op('Set or clear a member’s Toggle role override (Team plan)', 'admin', { '200': OK }, {
      requestBody: jsonBody(obj({ role: nullable(role) })),
    }),
  },
  [`${ORG}/audit`]: {
    parameters: [
      P.org,
      queryParam('projectId', str, 'Only this project'),
      queryParam('resourceType', str, 'e.g. flag, flag_config, segment, sdk_key, api_token'),
      queryParam('resourceId', str, 'Only this resource'),
      queryParam('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 }, 'Page size'),
      queryParam('before', int, '`nextBefore` from the previous page'),
    ],
    get: op('Read the audit log (paginated)', 'viewer', {
      '200': ok('Newest first. Pass `nextBefore` back as `before` until it is null.', obj({ events: { type: 'array', items: ref('AuditEvent') }, nextBefore: nullable(ms) })),
    }),
  },
  [`${ORG}/integrations`]: {
    parameters: [P.org],
    get: op('List webhook and Slack integrations', 'admin', { '200': ok('Integrations.', obj({ integrations: { type: 'array', items: ref('Integration') } })) }),
    post: op('Add a webhook or Slack integration', 'admin', {
      '200': ok('Created. Webhooks also get `secret` (signing secret), shown only in this response.', obj({ integration: ref('Integration'), secret: str }, ['integration'])),
    }, {
      requestBody: jsonBody(obj({
        kind: { enum: ['webhook', 'slack'] },
        url: { type: 'string', maxLength: 2048 },
        description: str,
        events: integrationEvents,
        projectId: nullable(str),
      }, ['kind', 'url'])),
    }),
  },
  [`${ORG}/integrations/{integration}`]: {
    parameters: [P.org, P.integration],
    get: op('Get an integration and its recent deliveries', 'admin', {
      '200': ok('The integration.', obj({ integration: ref('Integration'), deliveries: { type: 'array', items: ref('Delivery') } })),
    }),
    patch: op('Update an integration', 'admin', { '200': ok('Updated.', obj({ integration: ref('Integration') })) }, {
      requestBody: jsonBody(obj({ url: str, description: str, events: integrationEvents, projectId: nullable(str), enabled: bool }, [])),
    }),
    delete: op('Delete an integration', 'admin', { '200': OK }),
  },
  [`${ORG}/integrations/{integration}/test`]: {
    parameters: [P.org, P.integration],
    post: op('Send a test event now', 'admin', { '200': ok('The delivery.', obj({ delivery: ref('Delivery') })) }),
  },
  [`${ORG}/integrations/{integration}/secret`]: {
    parameters: [P.org, P.integration],
    post: op('Replace a webhook\u2019s signing secret', 'admin', { '200': ok('The new secret, shown only in this response.', obj({ secret: str })) }),
  },
  [`${ORG}/integrations/{integration}/deliveries/{delivery}/resend`]: {
    parameters: [P.org, P.integration, P.delivery],
    post: op('Send a delivery again as a new delivery', 'admin', { '200': ok('The new delivery.', obj({ delivery: ref('Delivery') })) }),
  },
  [`${ORG}/usage`]: {
    parameters: [P.org],
    get: op('Evaluations this month', 'viewer', {
      '200': ok(
        'Usage. `billing` is set on plans that bill evaluations above an allowance (Team): this billing period so far, and the estimated cost of the extra evaluations in cents.',
        obj(
          {
            month: str,
            evaluations: int,
            limit: nullable(int),
            softExceeded: bool,
            byFlag: { type: 'array', items: obj({ flag_key: str, eval_count: int }) },
            billing: nullable(
              obj({
                periodStart: int,
                periodEnd: int,
                evaluations: int,
                includedEvaluations: int,
                overageEvaluations: int,
                centsPerMillion: int,
                overageCents: int,
              }),
            ),
          },
          ['month', 'evaluations', 'limit', 'softExceeded', 'billing'],
        ),
      ),
    }),
  },
  [`${ORG}/billing`]: {
    parameters: [P.org],
    get: op('Plan, subscription and billing status', 'viewer', { '200': ok('Billing overview.', { type: 'object', additionalProperties: true }) }),
  },
  [`${ORG}/billing/checkout`]: {
    parameters: [P.org],
    post: op('Change plan (returns a Stripe Checkout URL when Stripe is used)', 'admin', {
      '200': ok('Where to go next.', obj({ mode: str, url: str })),
    }, { requestBody: jsonBody(obj({ plan: { enum: ['free', 'pro', 'team'] }, seats: { type: 'integer', minimum: 1, maximum: 500 } }, ['plan'])) }),
  },
  [`${ORG}/billing/portal`]: {
    parameters: [P.org],
    post: op('Open the Stripe customer portal', 'admin', { '200': ok('Portal URL.', obj({ mode: str, url: str })) }),
  },
};

// ---- change approvals (Team plan) ----------------------------------------------------

const changeRequestStatus = { enum: ['pending', 'approved', 'applied', 'rejected', 'cancelled', 'stale', 'failed'] };
const reviewChange = obj({
  field: { enum: ['enabled', 'offVariation', 'targets', 'rules', 'defaultServe', 'prerequisites', 'salt'] },
  label: str,
  before: { type: 'array', items: str },
  after: { type: 'array', items: str },
});
const person = obj({ id: str, email: str, name: str });
Object.assign(schemas, {
  ChangeRequest: obj({
    id: str,
    status: changeRequestStatus,
    title: { type: 'string', description: 'The author’s title, or the headline when they left it blank' },
    description: str,
    headline: { type: 'string', description: 'e.g. "Turn on new-checkout"' },
    project: obj({ id: str, slug: str, name: str }),
    environment: obj({ id: str, key: str, name: str, isProtected: bool, requiresReview: bool, reviewEnforced: bool }),
    flag: obj({ id: str, key: str, name: str, archived: bool }),
    change: { ...obj(targeting, []), description: 'The proposed change, in the PUT body’s shape' },
    changes: { type: 'array', items: reviewChange, description: 'Plain-English diff. Live while pending; as made, once closed.' },
    baseVersion: { type: 'integer', description: 'Config version the request was made against' },
    currentVersion: nullable(int),
    outdated: { type: 'boolean', description: 'Pending, but the environment changed since: approving will mark it stale' },
    requester: person,
    reviewer: nullable(person),
    reviewComment: nullable(str),
    error: nullable(str),
    createdAt: ms,
    updatedAt: ms,
    reviewedAt: nullable(ms),
    appliedAt: nullable(ms),
    canReview: bool,
    reviewBlockedReason: nullable(str),
    canCancel: bool,
  }),
});
const changeRequestBody = obj({ request: ref('ChangeRequest') });
const crId = pathParam('id', 'Change request id');
Object.assign(paths, {
  [`${FLAG}/environments/{env}/change-requests`]: {
    parameters: [P.org, P.project, P.flag, P.env],
    post: op('Submit a change for review', 'member', { '201': ok('Created, waiting for review.', changeRequestBody) }, {
      description:
        'Needs role: member. Only in an environment that needs a review (Team plan); elsewhere answers 409 `review_not_required`. At most 20 pending per flag and environment (409 `too_many_pending`).',
      requestBody: jsonBody(obj({ change: obj({ ...targeting, rotateSalt: bool }, []), title: { type: 'string', maxLength: 120 }, description: { type: 'string', maxLength: 2000 } }, ['change'])),
    }),
  },
  [`${ORG}/change-requests`]: {
    parameters: [
      P.org,
      queryParam('view', { enum: ['all', 'waiting', 'mine'] }, 'waiting: ones you can approve or reject now; mine: ones you made'),
      queryParam('status', changeRequestStatus, 'Only this status'),
      queryParam('project', str, 'Project slug or id'),
      queryParam('flag', str, 'Flag key or id'),
      queryParam('env', str, 'Environment key or id'),
      queryParam('limit', { type: 'integer', minimum: 1, maximum: 200, default: 50 }, 'Page size'),
      queryParam('before', int, 'created_at of the last item of the previous page (nextBefore)'),
    ],
    get: op('List change requests', 'viewer', {
      '200': ok('Newest first.', obj({
        requests: { type: 'array', items: ref('ChangeRequest') },
        nextBefore: nullable(ms),
        counts: obj({ waiting: int, mine: int, pending: int }),
      })),
    }),
  },
  [`${ORG}/change-requests/{id}`]: {
    parameters: [P.org, crId],
    get: op('Get a change request with its plain-English diff', 'viewer', { '200': ok('The request.', changeRequestBody) }),
  },
  [`${ORG}/change-requests/{id}/approve`]: {
    parameters: [P.org, crId],
    post: op('Approve and apply a change request', 'member (admin in a protected environment), not the author', {
      '200': ok('Applied.', obj({ request: ref('ChangeRequest'), rulesetVersion: int })),
    }, {
      description:
        'Needs role: member (admin in a protected environment), and not the author. Answers 409 `change_request_stale` if the environment changed after the request was made (nothing is applied), or 409 `change_request_failed` if the change no longer validates.',
      requestBody: jsonBody(obj({ comment: { type: 'string', maxLength: 2000 } }, []), false),
    }),
  },
  [`${ORG}/change-requests/{id}/reject`]: {
    parameters: [P.org, crId],
    post: op('Reject a change request', 'member (admin in a protected environment), not the author', { '200': ok('Rejected.', changeRequestBody) }, {
      requestBody: jsonBody(obj({ comment: { type: 'string', minLength: 1, maxLength: 2000 } })),
    }),
  },
  [`${ORG}/change-requests/{id}/cancel`]: {
    parameters: [P.org, crId],
    post: op('Cancel your own pending change request', 'the author', { '200': ok('Cancelled.', changeRequestBody) }),
  },
});

export const managementOpenApi = {
  securitySchemes: {
    ApiToken: {
      type: 'http',
      scheme: 'bearer',
      description:
        'Management API token: tgl_pat_... (personal, acts with the owner’s current role) or tgl_svc_... (service, fixed role). Create one in Settings > API tokens, through POST /api/orgs/{org}/tokens, or with `toggle login`. 600 requests a minute per token.',
    },
  },
  schemas,
  responses,
  headers,
  paths,
};

/** Adds the shared error responses and the quota header to the SDK endpoints. */
export function withSdkErrorResponses(sdkPaths: Record<string, Record<string, { responses?: Json }>>): typeof sdkPaths {
  const withQuota = new Set(['/api/v1/sdk/ruleset', '/api/v1/sdk/evaluate']);
  for (const [path, item] of Object.entries(sdkPaths)) {
    for (const operation of Object.values(item)) {
      const r = (operation.responses ??= {});
      r['401'] ??= resp('Unauthorized');
      r['429'] ??= resp('RateLimited');
      r['503'] ??= errorResponse('`sdk_delivery_disabled`: SDK delivery is switched off on this deployment.');
      const success = r['200'] as Json | undefined;
      if (withQuota.has(path) && success && !('$ref' in success)) {
        success.headers = { ...(success.headers as Json | undefined), 'X-Toggle-Quota-Warning': { $ref: '#/components/headers/QuotaWarning' } };
      }
    }
  }
  return sdkPaths;
}
