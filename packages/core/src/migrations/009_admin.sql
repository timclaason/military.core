-- Administration: the security officer role and the deployment's list of caveats. See docs/sign-in-and-admin.md.

-- Security officers grant clearance and caveats. Existing system administrators keep that power, as before.
alter table users add column is_security_officer boolean not null default false;
update users set is_security_officer = true where is_system_admin;

-- The caveats people can be granted, so a mistyped one cannot create a marking nobody holds.
create table caveats (
  name text primary key,
  description text not null default '',
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
-- Every caveat already in use is kept.
insert into caveats (name)
select distinct c from (
  select unnest(caveats) as c from users
  union select unnest(caveats) from objects
  union select unnest(caveats) from object_revisions
  union select unnest(caveats) from artifact_versions
  union select unnest(caveats) from comments
  union select unnest(caveats) from reviews
) used
on conflict do nothing;

-- An administrator can end someone's sessions.
alter table sessions drop constraint sessions_ended_reason_check;
alter table sessions add constraint sessions_ended_reason_check
  check (ended_reason in ('signed_out', 'idle', 'expired', 'disabled', 'ended_by_admin'));
