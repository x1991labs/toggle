-- Team usage billing.
--
-- Team pays per seat and for evaluations above its monthly allowance. Each UTC
-- day, once it has closed, the cron job sends that day's evaluation count for
-- every Team workspace to a Stripe billing meter. A row here records that a day
-- was sent, so it is never sent twice; Stripe also drops a repeated event
-- identifier (see apps/web/src/server/usage-billing.ts).

create table if not exists toggle.usage_reports (
  org_id       text not null references x1991.organizations (id) on delete cascade,
  -- UTC day, YYYY-MM-DD, matching toggle.evaluation_rollups.bucket_date.
  day          text not null,
  evaluations  bigint not null,
  reported_at  bigint not null,
  primary key (org_id, day)
);

-- ---- lock the table away from the Supabase Data API --------------------------

alter table toggle.usage_reports enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on toggle.usage_reports from %I', r);
    end if;
  end loop;
end;
$$;

revoke all on toggle.usage_reports from public;

insert into toggle.schema_migrations (name) values ('20261207000300_usage_reports')
on conflict (name) do nothing;
