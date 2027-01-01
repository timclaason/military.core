-- Notices about reviews: someone asks for your approval or concurrence, or decides on what you submitted.
alter table notifications alter column comment_id drop not null;
alter table notifications add column review_id uuid references reviews(id);
alter table notifications add column actor_id uuid references users(id);
-- What happened: submitted, approved, sent_back or revoked. Kept, because the review moves on.
alter table notifications add column event text;
alter table notifications drop constraint notifications_reason_check;
alter table notifications add constraint notifications_reason_check check (reason in ('mention', 'reply', 'review_requested', 'decided'));
alter table notifications add constraint notifications_about check ((comment_id is null) <> (review_id is null));
create index notifications_user on notifications (user_id, created_at);
