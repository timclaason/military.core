-- People named in a plan. A plan has at most one approver; owners and reviewers can be several.
create table plan_roles (
  plan_id uuid not null references objects(id),
  user_id uuid not null references users(id),
  role text not null check (role in ('owner', 'reviewer', 'approver')),
  created_by uuid not null references users(id),
  created_at timestamptz not null default now(),
  primary key (plan_id, user_id, role)
);
create unique index plan_roles_one_approver on plan_roles (plan_id) where role = 'approver';

-- Existing plans are owned by whoever created them.
insert into plan_roles (plan_id, user_id, role, created_by)
select o.id, o.created_by, 'owner', o.created_by from objects o where o.type_key = 'plan';

-- A submission of one item of a plan for approval, and what became of it.
-- It records the revision and content version submitted, and the item's marking at the time.
create table reviews (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references objects(id),
  object_id uuid not null references objects(id),
  state text not null check (state in ('in_review', 'changes_requested', 'approved', 'superseded', 'withdrawn', 'revoked')),
  revision integer not null,
  content_version integer,
  level text not null,
  caveats text[] not null,
  note text,
  submitted_by uuid not null references users(id),
  submitted_at timestamptz not null default now(),
  approver_id uuid not null references users(id),
  decided_by uuid references users(id),
  decided_at timestamptz,
  reason text
);
create unique index reviews_one_open on reviews (plan_id, object_id) where state = 'in_review';
create index reviews_plan on reviews (plan_id, submitted_at);
create index reviews_object on reviews (object_id, submitted_at);

-- Reviewers' concurrence. A reviewer can change their opinion; each change is audited.
create table review_opinions (
  review_id uuid not null references reviews(id),
  user_id uuid not null references users(id),
  opinion text not null check (opinion in ('concur', 'non_concur')),
  comment text,
  created_at timestamptz not null default now(),
  primary key (review_id, user_id)
);

-- Small teams may let the person who submitted an item approve it.
alter table workspaces add column allow_self_approval boolean not null default false;
