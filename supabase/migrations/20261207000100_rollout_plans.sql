-- Gradual rollouts.
--
-- A plan moves one flag's "everyone else" setting in one environment through
-- a ramp of percentages, e.g. 1% now, 10% tomorrow, 50% Friday, 100% Monday.
-- Each step is a row that applies exactly once, claimed the same way as
-- scheduled changes: UPDATE ... SET status = 'running' WHERE status = 'pending'.
-- Steps of one plan apply strictly in order, one per run, at least 15 minutes
-- apart (see apps/web/src/server/rollout-plans.ts and docs/gradual-rollouts.md).

create table if not exists toggle.rollout_plans (
  id               text primary key,
  org_id           text not null references x1991.organizations (id) on delete cascade,
  project_id       text not null references toggle.projects (id) on delete cascade,
  environment_id   text not null references toggle.environments (id) on delete cascade,
  flag_id          text not null references toggle.flags (id) on delete cascade,
  -- The variation being rolled out, and the one everyone else keeps getting.
  variation        text not null,
  other_variation  text not null,
  bucket_by        text not null default 'key',
  status           text not null default 'running'
                   check (status in ('running', 'paused', 'completed', 'cancelled')),
  paused_reason    text,
  -- The default serve the plan last wrote (or found when it started). Anything
  -- else in flag_configs means someone changed it by hand, and the plan pauses.
  expected_serve   jsonb not null,
  last_step_at     bigint,
  created_by       text not null,
  created_by_email text not null default '',
  created_role     text not null check (created_role in ('admin', 'member', 'viewer')),
  created_at       bigint not null,
  updated_at       bigint not null,
  finished_at      bigint
);

-- At most one running or paused plan per flag and environment.
create unique index if not exists toggle_rollout_plans_one_active_idx
  on toggle.rollout_plans (flag_id, environment_id)
  where status in ('running', 'paused');
create index if not exists toggle_rollout_plans_flag_idx
  on toggle.rollout_plans (flag_id, created_at desc);
create index if not exists toggle_rollout_plans_running_idx
  on toggle.rollout_plans (environment_id)
  where status = 'running';

create table if not exists toggle.rollout_plan_steps (
  plan_id        text not null references toggle.rollout_plans (id) on delete cascade,
  position       integer not null check (position >= 0 and position < 10),
  -- Share of everyone else who get the plan's variation, out of 100000 (100%).
  weight         integer not null check (weight >= 0 and weight <= 100000),
  run_at         bigint not null,
  status         text not null default 'pending'
                 check (status in ('pending', 'running', 'applied', 'skipped', 'failed')),
  claimed_at     bigint,
  applied_at     bigint,
  config_version integer,
  error          text,
  primary key (plan_id, position)
);

create index if not exists toggle_rollout_plan_steps_due_idx
  on toggle.rollout_plan_steps (run_at)
  where status = 'pending';

-- ---- lock the tables away from the Supabase Data API --------------------------

alter table toggle.rollout_plans enable row level security;
alter table toggle.rollout_plan_steps enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on toggle.rollout_plans from %I', r);
      execute format('revoke all on toggle.rollout_plan_steps from %I', r);
    end if;
  end loop;
end;
$$;

revoke all on toggle.rollout_plans from public;
revoke all on toggle.rollout_plan_steps from public;

insert into toggle.schema_migrations (name) values ('20261207000100_rollout_plans')
on conflict (name) do nothing;
