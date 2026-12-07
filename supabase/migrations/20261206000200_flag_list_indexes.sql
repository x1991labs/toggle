-- Flag list pagination: the Flags page and API list a project's flags newest first and page
-- through them with a (created_at, id) cursor; archived flags page by (archived_at, id).

create index if not exists toggle_flags_project_active_created_idx
  on toggle.flags (project_id, created_at desc, id desc)
  where archived_at is null;

create index if not exists toggle_flags_project_archived_idx
  on toggle.flags (project_id, archived_at desc, id desc)
  where archived_at is not null;

insert into toggle.schema_migrations (name) values ('20261206000200_flag_list_indexes')
on conflict (name) do nothing;
