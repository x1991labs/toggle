-- Toggle product schema.
--
-- Completely isolated from Parity and other x1991 products. Every table is
-- tenant-scoped by `org_id` and timestamps are `bigint` epoch milliseconds.
-- Locked down with RLS (no policies) and revoked from public/anon/authenticated.

create schema if not exists toggle;

create table if not exists toggle.schema_migrations (
  name       text primary key,
  applied_at timestamptz not null default now()
);

-- ---- projects ---------------------------------------------------------------

create table if not exists toggle.projects (
  id          text primary key,
  org_id      text not null references x1991.organizations (id) on delete cascade,
  slug        text not null,
  name        text not null,
  description text not null default '',
  archived_at bigint,
  created_at  bigint not null,
  updated_at  bigint not null,
  constraint toggle_projects_org_slug_key unique (org_id, slug)
);
create index if not exists toggle_projects_org_idx on toggle.projects (org_id);

-- ---- environments -----------------------------------------------------------

create table if not exists toggle.environments (
  id              text primary key,
  org_id          text not null references x1991.organizations (id) on delete cascade,
  project_id      text not null references toggle.projects (id) on delete cascade,
  key             text not null,
  name            text not null,
  is_protected    boolean not null default false,
  sort_order      integer not null default 0,
  ruleset_version integer not null default 1,
  created_at      bigint not null,
  updated_at      bigint not null,
  constraint toggle_environments_project_key_key unique (project_id, key)
);
create index if not exists toggle_environments_org_project_idx
  on toggle.environments (org_id, project_id, sort_order);

-- ---- sdk keys ---------------------------------------------------------------

create table if not exists toggle.sdk_keys (
  id             text primary key,
  org_id         text not null references x1991.organizations (id) on delete cascade,
  environment_id text not null references toggle.environments (id) on delete cascade,
  kind           text not null check (kind in ('server', 'client')),
  label          text not null,
  key_prefix     text not null,
  key_hash       text not null,
  last_used_at   bigint,
  revoked_at     bigint,
  created_by     text not null,
  created_at     bigint not null,
  constraint toggle_sdk_keys_hash_key unique (key_hash)
);
create index if not exists toggle_sdk_keys_env_idx on toggle.sdk_keys (environment_id) where revoked_at is null;

-- ---- flags ------------------------------------------------------------------

create table if not exists toggle.flags (
  id                    text primary key,
  org_id                text not null references x1991.organizations (id) on delete cascade,
  project_id            text not null references toggle.projects (id) on delete cascade,
  key                   text not null,
  name                  text not null,
  description           text not null default '',
  value_type            text not null check (value_type in ('boolean', 'string', 'number', 'json')),
  variations            jsonb not null,
  client_side_available boolean not null default false,
  tags                  jsonb not null default '[]'::jsonb,
  temporary             boolean not null default true,
  archived_at           bigint,
  created_by            text not null,
  created_at            bigint not null,
  updated_at            bigint not null,
  constraint toggle_flags_project_key_key unique (project_id, key)
);
create index if not exists toggle_flags_org_project_idx on toggle.flags (org_id, project_id);

-- ---- per-environment flag configs -------------------------------------------

create table if not exists toggle.flag_configs (
  flag_id        text not null references toggle.flags (id) on delete cascade,
  environment_id text not null references toggle.environments (id) on delete cascade,
  org_id         text not null references x1991.organizations (id) on delete cascade,
  enabled        boolean not null default false,
  off_variation  text not null,
  default_serve  jsonb not null,
  targets        jsonb not null default '{}'::jsonb,
  rules          jsonb not null default '[]'::jsonb,
  prerequisites  jsonb not null default '[]'::jsonb,
  salt           text not null,
  version        integer not null default 1,
  updated_by     text not null,
  updated_at     bigint not null,
  primary key (flag_id, environment_id)
);
create index if not exists toggle_flag_configs_env_idx on toggle.flag_configs (environment_id);

-- ---- segments ---------------------------------------------------------------

create table if not exists toggle.segments (
  id             text primary key,
  org_id         text not null references x1991.organizations (id) on delete cascade,
  environment_id text not null references toggle.environments (id) on delete cascade,
  key            text not null,
  name           text not null,
  description    text not null default '',
  included_keys  jsonb not null default '[]'::jsonb,
  excluded_keys  jsonb not null default '[]'::jsonb,
  rules          jsonb not null default '[]'::jsonb,
  version        integer not null default 1,
  updated_by     text not null,
  created_at     bigint not null,
  updated_at     bigint not null,
  constraint toggle_segments_env_key_key unique (environment_id, key)
);
create index if not exists toggle_segments_org_env_idx on toggle.segments (org_id, environment_id);

-- ---- compiled ruleset snapshots ---------------------------------------------

create table if not exists toggle.ruleset_snapshots (
  environment_id text not null references toggle.environments (id) on delete cascade,
  org_id         text not null references x1991.organizations (id) on delete cascade,
  version        integer not null,
  etag           text not null,
  payload_json   text not null,
  signature      text not null,
  published_at   bigint not null,
  primary key (environment_id, version)
);
create index if not exists toggle_ruleset_snapshots_latest_idx
  on toggle.ruleset_snapshots (environment_id, version desc);

-- ---- privacy-safe evaluation rollups (counts only, zero PII) ----------------

create table if not exists toggle.evaluation_rollups (
  org_id         text not null references x1991.organizations (id) on delete cascade,
  environment_id text not null references toggle.environments (id) on delete cascade,
  flag_key       text not null,
  variation_key  text not null,
  bucket_date    text not null,
  eval_count     bigint not null default 0,
  primary key (environment_id, flag_key, variation_key, bucket_date)
);
create index if not exists toggle_evaluation_rollups_org_date_idx
  on toggle.evaluation_rollups (org_id, bucket_date);

-- ---- per-product role overrides ---------------------------------------------

create table if not exists toggle.member_roles (
  org_id     text not null references x1991.organizations (id) on delete cascade,
  user_id    text not null references x1991.users (id) on delete cascade,
  role       text not null check (role in ('admin', 'member', 'viewer')),
  updated_at bigint not null,
  primary key (org_id, user_id)
);

-- ---- audit log --------------------------------------------------------------

create table if not exists toggle.audit_log (
  id             text primary key,
  org_id         text not null references x1991.organizations (id) on delete cascade,
  project_id     text,
  environment_id text,
  actor_id       text not null,
  actor_email    text not null default '',
  action         text not null,
  resource_type  text not null,
  resource_id    text not null,
  summary        text not null,
  before_json    jsonb,
  after_json     jsonb,
  created_at     bigint not null
);
create index if not exists toggle_audit_log_org_created_idx
  on toggle.audit_log (org_id, created_at desc);

-- ---- lock the schema away from the Supabase Data API ------------------------

do $$
declare
  t record;
  r text;
begin
  for t in select tablename from pg_tables where schemaname = 'toggle' loop
    execute format('alter table toggle.%I enable row level security', t.tablename);
  end loop;
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema toggle from %I', r);
      execute format('revoke all on all tables in schema toggle from %I', r);
      execute format('revoke all on all sequences in schema toggle from %I', r);
      execute format('revoke all on all functions in schema toggle from %I', r);
      execute format('alter default privileges in schema toggle revoke all on tables from %I', r);
      execute format('alter default privileges in schema toggle revoke all on sequences from %I', r);
      execute format('alter default privileges in schema toggle revoke all on functions from %I', r);
    end if;
  end loop;
end;
$$;

revoke all on schema toggle from public;
revoke all on all tables in schema toggle from public;
revoke all on all sequences in schema toggle from public;

insert into toggle.schema_migrations (name) values ('20261205000100_toggle_product')
on conflict (name) do nothing;
