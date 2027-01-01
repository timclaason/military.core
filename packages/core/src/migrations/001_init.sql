create table users (
  id uuid primary key default gen_random_uuid(),
  subject text not null unique,
  display_name text not null,
  level text not null default 'UNCLASSIFIED',
  caveats text[] not null default '{}',
  is_system_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table workspaces (
  id uuid primary key default gen_random_uuid(),
  parent_id uuid references workspaces(id),
  name text not null,
  kind text not null,
  created_at timestamptz not null default now()
);

create table memberships (
  workspace_id uuid not null references workspaces(id),
  user_id uuid not null references users(id),
  role text not null check (role in ('viewer', 'editor', 'admin')),
  primary key (workspace_id, user_id)
);
create index memberships_user on memberships (user_id);

-- Built-in types live in code (@military/domain). This table holds workspace-defined types.
create table custom_types (
  workspace_id uuid not null references workspaces(id),
  key text not null,
  label text not null,
  fields jsonb not null,
  version integer not null default 1,
  primary key (workspace_id, key)
);

create table objects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  type_key text not null,
  title text not null,
  data jsonb not null,
  level text not null,
  caveats text[] not null default '{}',
  revision integer not null default 1,
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  search tsvector generated always as (
    to_tsvector('simple'::regconfig, title) || jsonb_to_tsvector('simple'::regconfig, data, '["string", "numeric"]')
  ) stored
);
create index objects_workspace_type on objects (workspace_id, type_key) where deleted_at is null;
create index objects_search on objects using gin (search);

-- Each revision keeps its own marking, so lowering an object's marking does not expose older content.
create table object_revisions (
  object_id uuid not null references objects(id),
  revision integer not null,
  title text not null,
  data jsonb not null,
  level text not null,
  caveats text[] not null,
  author_id uuid not null references users(id),
  created_at timestamptz not null default now(),
  note text,
  primary key (object_id, revision)
);

-- Removed relationships are kept so past states of a plan can be reconstructed.
create table relationships (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  from_id uuid not null references objects(id),
  to_id uuid not null references objects(id),
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  removed_by uuid references users(id),
  removed_at timestamptz,
  check (from_id <> to_id)
);
create unique index relationships_live on relationships (kind, from_id, to_id) where removed_at is null;
create index relationships_from on relationships (from_id) where removed_at is null;
create index relationships_to on relationships (to_id) where removed_at is null;

create table audit_events (
  id bigint generated always as identity primary key,
  at timestamptz not null,
  actor_id uuid references users(id),
  action text not null,
  workspace_id uuid,
  resource_type text not null,
  resource_id text not null,
  detail text not null,
  previous_hash text not null,
  hash text not null
);
create index audit_workspace on audit_events (workspace_id, id);

create function reject_audit_change() returns trigger language plpgsql as $$
begin
  raise exception 'audit_events is append-only';
end $$;
create trigger audit_append_only before update or delete or truncate on audit_events
  for each statement execute function reject_audit_change();
