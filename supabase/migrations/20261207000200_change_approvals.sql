-- Change approvals (Team plan).
--
-- An admin can mark an environment as "Changes need a review". While the org
-- is on a plan with the change_approvals capability, nobody can change flag
-- targeting there directly: they submit a change request and a different
-- person approves it, which applies the change. Turning a flag off on its own
-- stays allowed without review (the kill switch).
--
-- If the org moves to a plan without the capability, requires_review stays
-- stored but is not enforced.

alter table toggle.environments
  add column if not exists requires_review boolean not null default false;

create table if not exists toggle.change_requests (
  id               text primary key,
  org_id           text not null references x1991.organizations (id) on delete cascade,
  project_id       text not null references toggle.projects (id) on delete cascade,
  environment_id   text not null references toggle.environments (id) on delete cascade,
  flag_id          text not null references toggle.flags (id) on delete cascade,
  -- The proposed change, in the same shape as the PUT /flags/{flag}/environments/{env} body.
  change           jsonb not null,
  -- The plain-English diff against the config the request was made against.
  changes          jsonb not null default '[]'::jsonb,
  -- toggle.flag_configs.version when the request was made. Approval applies
  -- nothing if the config has moved on since.
  base_version     integer not null,
  title            text not null default '',
  description      text not null default '',
  status           text not null default 'pending'
                   check (status in ('pending', 'approved', 'applied', 'rejected', 'cancelled', 'stale', 'failed')),
  requester_id     text not null,
  requester_email  text not null default '',
  reviewer_id      text,
  reviewer_email   text,
  review_comment   text,
  error            text,
  created_at       bigint not null,
  updated_at       bigint not null,
  reviewed_at      bigint,
  applied_at       bigint
);

create index if not exists toggle_change_requests_org_idx
  on toggle.change_requests (org_id, created_at desc);
create index if not exists toggle_change_requests_pending_idx
  on toggle.change_requests (flag_id, environment_id)
  where status = 'pending';
create index if not exists toggle_change_requests_requester_idx
  on toggle.change_requests (org_id, requester_id, created_at desc);

-- ---- lock the table away from the Supabase Data API --------------------------

alter table toggle.change_requests enable row level security;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on toggle.change_requests from %I', r);
    end if;
  end loop;
end;
$$;

revoke all on toggle.change_requests from public;

insert into toggle.schema_migrations (name) values ('20261207000200_change_approvals')
on conflict (name) do nothing;
