-- Planning processes defined by a workspace. Built-in processes live in code (@military/domain).
-- A process is available to the workspace that defines it and every workspace below it.
create table processes (
  workspace_id uuid not null references workspaces(id),
  key text not null,
  label text not null,
  description text not null,
  steps jsonb not null,
  version integer not null default 1,
  primary key (workspace_id, key)
);

-- A plan keeps a copy of the process definition it follows, so later changes to the process cannot break it.
create table plans (
  object_id uuid primary key references objects(id),
  process_workspace_id uuid references workspaces(id),
  process jsonb not null,
  step_status jsonb not null default '{}'
);

-- The slot of the plan's process that an "is in plan" relationship fills. One item can fill several slots.
alter table relationships add column slot text;
drop index relationships_live;
create unique index relationships_live on relationships (kind, from_id, to_id, coalesce(slot, '')) where removed_at is null;
