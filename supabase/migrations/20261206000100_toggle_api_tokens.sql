-- Management API tokens and CLI device login.
--
-- api_tokens: personal tokens (tgl_pat_) belong to one user in one org and act
-- with that user's current role there; service tokens (tgl_svc_) belong to the
-- org and carry a fixed role. Only a SHA-256 hash of the secret is stored.
--
-- cli_device_codes: short-lived device authorization requests for
-- `toggle login`. Both codes are stored hashed; the token itself is minted
-- when the CLI collects it, so no secret is ever stored in plaintext.

create table if not exists toggle.api_tokens (
  id           text primary key,
  org_id       text not null references x1991.organizations (id) on delete cascade,
  kind         text not null check (kind in ('personal', 'service')),
  user_id      text references x1991.users (id) on delete cascade,
  role         text check (role in ('admin', 'member', 'viewer')),
  name         text not null,
  token_prefix text not null,
  token_hash   text not null,
  created_by   text not null,
  created_at   bigint not null,
  last_used_at bigint,
  expires_at   bigint,
  revoked_at   bigint,
  constraint toggle_api_tokens_hash_key unique (token_hash),
  constraint toggle_api_tokens_kind_shape check (
    (kind = 'personal' and user_id is not null and role is null)
    or (kind = 'service' and user_id is null and role is not null)
  )
);
create index if not exists toggle_api_tokens_org_idx on toggle.api_tokens (org_id, created_at desc);
create index if not exists toggle_api_tokens_user_idx on toggle.api_tokens (org_id, user_id) where user_id is not null;

create table if not exists toggle.cli_device_codes (
  id               text primary key,
  device_code_hash text not null,
  user_code_hash   text not null,
  client_name      text not null default '',
  status           text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'consumed')),
  org_id           text references x1991.organizations (id) on delete cascade,
  user_id          text references x1991.users (id) on delete cascade,
  token_id         text,
  created_at       bigint not null,
  expires_at       bigint not null,
  decided_at       bigint,
  constraint toggle_cli_device_codes_device_key unique (device_code_hash),
  constraint toggle_cli_device_codes_user_key unique (user_code_hash)
);
create index if not exists toggle_cli_device_codes_expires_idx on toggle.cli_device_codes (expires_at);

alter table toggle.api_tokens enable row level security;
alter table toggle.cli_device_codes enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on toggle.api_tokens from %I', r);
      execute format('revoke all on toggle.cli_device_codes from %I', r);
    end if;
  end loop;
end;
$$;

revoke all on toggle.api_tokens from public;
revoke all on toggle.cli_device_codes from public;

insert into toggle.schema_migrations (name) values ('20261206000100_toggle_api_tokens')
on conflict (name) do nothing;
