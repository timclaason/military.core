-- Plans are shared: each has a list of who may see and change it, and items follow their home plan.
-- See "Plans are shared" in docs/architecture.md.

-- The top-level workspace a workspace belongs to: its organisation.
create function workspace_org(ws uuid) returns uuid language sql stable as $$
  with recursive up (id, parent_id) as (
    select id, parent_id from workspaces where id = ws
    union all
    select w.id, w.parent_id from workspaces w join up on w.id = up.parent_id
  )
  select id from up where parent_id is null
$$;

-- Named sets of people in an organisation, to share plans with.
create table groups (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references workspaces(id),
  name text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);
create unique index groups_name on groups (org_id, lower(name));

create table group_members (
  group_id uuid not null references groups(id) on delete cascade,
  user_id uuid not null references users(id),
  primary key (group_id, user_id)
);
create index group_members_user on group_members (user_id);

-- Who a plan is shared with: one person, one group or one workspace's members, each with a role.
create table plan_grants (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references objects(id),
  user_id uuid references users(id),
  group_id uuid references groups(id) on delete cascade,
  workspace_id uuid references workspaces(id),
  role text not null check (role in ('viewer', 'editor', 'admin')),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  check (num_nonnulls(user_id, group_id, workspace_id) = 1)
);
create unique index plan_grants_user on plan_grants (plan_id, user_id) where user_id is not null;
create unique index plan_grants_group on plan_grants (plan_id, group_id) where group_id is not null;
create unique index plan_grants_workspace on plan_grants (plan_id, workspace_id) where workspace_id is not null;

create function role_rank(role text) returns integer language sql immutable as $$
  select case role when 'admin' then 3 when 'editor' then 2 when 'viewer' then 1 else 0 end
$$;

-- A person's role in a plan as a rank, 0 for none. Through a workspace, members get at most their own workspace role.
create function plan_role(plan uuid, person uuid) returns integer language sql stable as $$
  select coalesce(max(case
    when g.user_id is not null then case when g.user_id = person then role_rank(g.role) else 0 end
    when g.group_id is not null then
      case when exists (select 1 from group_members gm where gm.group_id = g.group_id and gm.user_id = person) then role_rank(g.role) else 0 end
    else (select least(role_rank(g.role), role_rank(m.role)) from memberships m where m.workspace_id = g.workspace_id and m.user_id = person)
  end), 0)
  from plan_grants g where g.plan_id = plan
$$;

-- Each item belongs to at most one plan, which decides who may see it. A plan belongs to itself.
alter table objects add column plan_id uuid references objects(id);
create index objects_plan on objects (plan_id) where plan_id is not null;
update objects set plan_id = id where type_key = 'plan';
-- An item already in plans belongs to the first it joined.
update objects o set plan_id = first.plan_id
from (
  select distinct on (from_id) from_id, to_id as plan_id from relationships
  where kind = 'in_plan' and removed_at is null order by from_id, created_at, id
) first
where o.id = first.from_id and o.type_key <> 'plan';

-- Existing plans stay as they were: shared with their workspace, where each member keeps their own role.
insert into plan_grants (plan_id, workspace_id, role, created_by)
select id, workspace_id, 'admin', created_by from objects where type_key = 'plan';
