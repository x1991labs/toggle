-- Outgoing notifications: signed webhooks and Slack incoming webhooks.
--
-- integrations: one row per endpoint. Webhook signing secrets and Slack
-- incoming-webhook URLs are secrets, so they are stored encrypted with a key
-- derived from TOGGLE_SIGNING_SECRET (AES-256-GCM); `url` holds what the
-- dashboard shows (the webhook URL, or a masked Slack URL).
--
-- integration_deliveries: one row per attempt series for an event. The body is
-- stored exactly as sent so retries and resends deliver the same bytes. Failed
-- deliveries are retried lazily (next audit event or dashboard visit) up to 5
-- attempts with backoff; an endpoint is disabled after 20 consecutive failures.

create table if not exists toggle.integrations (
  id                   text primary key,
  org_id               text not null references x1991.organizations (id) on delete cascade,
  kind                 text not null check (kind in ('webhook', 'slack')),
  description          text not null default '',
  url                  text not null,
  target_enc           text,
  secret_enc           text,
  secret_prefix        text,
  events               jsonb not null default '["all"]'::jsonb,
  project_id           text references toggle.projects (id) on delete cascade,
  enabled              boolean not null default true,
  disabled_reason      text check (disabled_reason in ('manual', 'failures')),
  disabled_at          bigint,
  consecutive_failures integer not null default 0,
  last_delivery_at     bigint,
  last_success_at      bigint,
  created_by           text not null,
  created_at           bigint not null,
  updated_at           bigint not null
);
create index if not exists toggle_integrations_org_idx on toggle.integrations (org_id, created_at);

create table if not exists toggle.integration_deliveries (
  id              text primary key,
  org_id          text not null references x1991.organizations (id) on delete cascade,
  integration_id  text not null references toggle.integrations (id) on delete cascade,
  event_id        text not null,
  event_type      text not null,
  summary         text not null default '',
  body            text not null,
  status          text not null check (status in ('pending', 'succeeded', 'retrying', 'failed')),
  attempts        integer not null default 0,
  response_status integer,
  response_body   text,
  duration_ms     integer,
  error           text,
  next_attempt_at bigint,
  manual          boolean not null default false,
  created_at      bigint not null,
  updated_at      bigint not null
);
create index if not exists toggle_integration_deliveries_integration_idx
  on toggle.integration_deliveries (integration_id, created_at desc);
create index if not exists toggle_integration_deliveries_due_idx
  on toggle.integration_deliveries (org_id, next_attempt_at)
  where status = 'retrying';

alter table toggle.integrations enable row level security;
alter table toggle.integration_deliveries enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on toggle.integrations from %I', r);
      execute format('revoke all on toggle.integration_deliveries from %I', r);
    end if;
  end loop;
end;
$$;

revoke all on toggle.integrations from public;
revoke all on toggle.integration_deliveries from public;

insert into toggle.schema_migrations (name) values ('20261206000400_toggle_integrations')
on conflict (name) do nothing;
