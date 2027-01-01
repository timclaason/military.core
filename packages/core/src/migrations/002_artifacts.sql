-- Live content is a log of Yjs updates. Each is stored before its author is told it was saved.
create table artifact_updates (
  id bigint generated always as identity primary key,
  object_id uuid not null references objects(id),
  data bytea not null
);
create index artifact_updates_object on artifact_updates (object_id, id);

create table artifact_versions (
  object_id uuid not null references objects(id),
  version integer not null,
  data bytea not null,
  level text not null,
  caveats text[] not null,
  contributors uuid[] not null,
  note text,
  created_at timestamptz not null default now(),
  primary key (object_id, version)
);

-- Text of documents and spreadsheets, so they can be found by search.
alter table objects add column body text not null default '';
alter table objects drop column search;
alter table objects add column search tsvector generated always as (
  to_tsvector('simple'::regconfig, title)
  || jsonb_to_tsvector('simple'::regconfig, data, '["string", "numeric"]')
  || to_tsvector('simple'::regconfig, body)
) stored;
create index objects_search on objects using gin (search);

create table comments (
  id uuid primary key default gen_random_uuid(),
  object_id uuid not null references objects(id),
  -- Replies point at the comment that started the thread.
  thread_id uuid references comments(id),
  kind text not null check (kind in ('comment', 'decision')),
  body text not null,
  quote text,
  anchor text,
  -- The object's marking when this was written, so lowering the object's marking does not expose it.
  level text not null,
  caveats text[] not null,
  author_id uuid not null references users(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references users(id)
);
create index comments_object on comments (object_id, created_at);
create index comments_thread on comments (thread_id);

create table notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id),
  comment_id uuid not null references comments(id),
  reason text not null check (reason in ('mention', 'reply')),
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id, comment_id)
);
