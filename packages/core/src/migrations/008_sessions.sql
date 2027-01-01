-- Browser sign-in through the identity provider. See docs/sign-in-and-admin.md.

-- The browser holds a random session ID in a cookie it cannot read; only its hash is stored.
create table sessions (
  id_hash bytea primary key,
  user_id uuid not null references users(id),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  -- Pushed back by activity, never past expires_at.
  idle_expires_at timestamptz not null,
  expires_at timestamptz not null,
  ended_at timestamptz,
  ended_reason text check (ended_reason in ('signed_out', 'idle', 'expired', 'disabled')),
  -- Kept only to ask the identity provider to sign the person out too.
  id_token text
);
create index sessions_user on sessions (user_id) where ended_at is null;

-- A sign-in in progress, bound to the browser that started it by a cookie holding its ID.
create table sign_in_attempts (
  id_hash bytea primary key,
  state text not null,
  nonce text not null,
  code_verifier text not null,
  return_to text not null,
  notice_accepted boolean not null,
  created_at timestamptz not null default now()
);

alter table users add column email text;
alter table users add column disabled_at timestamptz;
alter table users add column last_sign_in_at timestamptz;
-- The sign-in before the current one, which the account menu shows.
alter table users add column previous_sign_in_at timestamptz;
