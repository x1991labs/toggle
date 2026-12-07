-- Scheduled flag changes.
--
-- A change to one flag in one environment that should publish at `run_at`
-- (epoch milliseconds). Workers has no long-running process, so due rows are
-- claimed lazily and idempotently by SDK traffic, dashboard reads and a cron
-- call: a single UPDATE ... WHERE status = 'pending' AND run_at <= now moves
-- each row to 'running' exactly once, then to 'applied' or 'failed'.

create table if not exists toggle.scheduled_flag_changes (
  id               text primary key,
  org_id           text not null references x1991.organizations (id) on delete cascade,
  project_id       text not null references toggle.projects (id) on delete cascade,
  environment_id   text not null references toggle.environments (id) on delete cascade,
  flag_id          text not null references toggle.flags (id) on delete cascade,
  kind             text not null check (kind in ('draft', 'turn_on', 'turn_off', 'rollout')),
  payload          jsonb not null,
  summary          text not null,
  run_at           bigint not null,
  status           text not null default 'pending'
                   check (status in ('pending', 'running', 'applied', 'cancelled', 'failed')),
  created_by       text not null,
  created_by_email text not null default '',
  created_role     text not null check (created_role in ('admin', 'member', 'viewer')),
  created_at       bigint not null,
  claimed_at       bigint,
  applied_at       bigint,
  cancelled_by     text,
  cancelled_at     bigint,
  error            text
);

create index if not exists toggle_scheduled_flag_changes_due_idx
  on toggle.scheduled_flag_changes (run_at)
  where status = 'pending';
create index if not exists toggle_scheduled_flag_changes_env_due_idx
  on toggle.scheduled_flag_changes (environment_id, run_at)
  where status = 'pending';
create index if not exists toggle_scheduled_flag_changes_flag_idx
  on toggle.scheduled_flag_changes (flag_id, environment_id, run_at);

-- ---- lock the table away from the Supabase Data API --------------------------

alter table toggle.scheduled_flag_changes enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on toggle.scheduled_flag_changes from %I', r);
    end if;
  end loop;
end;
$$;

revoke all on toggle.scheduled_flag_changes from public;

insert into toggle.schema_migrations (name) values ('20261206000300_flag_schedules')
on conflict (name) do nothing;
