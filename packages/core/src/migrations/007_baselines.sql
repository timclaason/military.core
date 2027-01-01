-- Plan baselines, and notices when something approved has changed. See docs/review-and-approval.md.

-- When live content last changed, set as it is indexed. Revisions cover the other fields through updated_at.
alter table objects add column content_changed_at timestamptz;
-- Content changed before this was tracked is treated as changed, so approvals compare it rather than assume it is unchanged.
update objects set content_changed_at = now()
  where type_key in ('document', 'spreadsheet', 'course_of_action', 'decision_matrix', 'map');

-- Submitting the plan records each item in it, at the revision and content version the approver is asked to approve.
create table baseline_items (
  review_id uuid not null references reviews(id),
  object_id uuid not null references objects(id),
  slot text not null,
  revision integer not null,
  content_version integer,
  primary key (review_id, object_id, slot)
);

-- When an approval was first found to no longer match, so open pages are told once rather than on every edit.
alter table reviews add column flagged_at timestamptz;

-- A change notice names what changed, which may be the approved item or something it depends on.
alter table notifications add column cause_id uuid references objects(id);
alter table notifications drop constraint notifications_reason_check;
alter table notifications add constraint notifications_reason_check
  check (reason in ('mention', 'reply', 'review_requested', 'decided', 'changed'));
-- Each person hears once that an approval has changed, until something is approved again.
create unique index notifications_changed on notifications (review_id, user_id) where reason = 'changed';
