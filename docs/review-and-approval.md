# Design: review and approval

Status: approved, with the proposed defaults below. Stages 1 to 3 are built; see the build order.

## Problem

A plan now moves through its process, but its key decisions are not recorded as decisions. Selecting a course of action is picking from a list, and the plan's status is a field anyone can change. Nothing records who approved what, exactly what they approved, or whether it has changed since. That is what a commander, a higher headquarters or an after-action review will ask first.

## Summary

- **Each plan names its people:** an owner, reviewers and an approver.
- **Items in a plan can be submitted for approval.** This covers the plan itself, the selected course of action, the order, or any other item in a slot. Reviewers record whether they concur, and the approver approves or sends it back.
- **An approval applies to exactly what was submitted:** the item's revision and content version at that moment. Approving the plan records a **baseline**: every item in it, at the version approved.
- **Nothing is locked.** People keep working. Anything that changes after approval is flagged "changed since approval". The owner and approver get a notice once, and can see what changed.
- **Everything is recorded:** submissions, concurrences, decisions and withdrawals go in the audit log, with comments in the item's thread.

This builds on what exists: revisions and content versions, impact analysis, comments with recorded decisions, the inbox, markings and the audit log.

## People in a plan

| Role | Can | Default |
| --- | --- | --- |
| Owner | Submit items, withdraw a submission, name reviewers and the approver | The plan's creator |
| Reviewer | Concur or non-concur, with a comment | None |
| Approver | Approve, send back, or withdraw an approval, with a reason | None, so the approval controls stay hidden until one is named |

- **Membership:** each person must be a member of the workspace. A viewer can be a reviewer or the approver, because commanders often read but do not edit. Recording a decision is the only write they get.
- **Changing roles:** the owner or a workspace admin names people. Changes are audited, and an open review keeps the approver it was submitted to.
- **Authority, not sign-in:** these are roles within the plan. They work in development sign-in now and with single sign-on later.

## What gets approved

Approval applies to items in the plan. A process definition marks the slots that need approval with `approval: true`. In MDMP these are the selected course of action (the commander's decision) and the operation order. The plan itself can always be submitted. Steps still guide rather than block: a step that holds an unapproved item suggests submitting it, but it can still be marked done.

Items outside any plan are not submitted. Approval has to belong to a plan, so the plan's approver decides it.

## A review

```
Draft ──submit──▶ In review ──approve──▶ Approved ──next approval──▶ Superseded
                     │   ▲                  │
          send back  │   │ resubmit         └──withdraw approval──▶ Draft
                     ▼   │
               Changes requested
```

- **Submitting** records a snapshot: the item's current revision and, for live content, a content version saved at that moment, titled "Submitted for approval". The submission carries the item's marking, as comments do.
- **Editing during review** is allowed. The review shows "changed since submitted" with a link to what changed. The approver can still approve the submitted snapshot, or send it back for resubmission. Approving never silently covers later edits.
- **Reviewers** record Concur or Non-concur, each with an optional comment. The approver sees every opinion, but approval does not wait for them, since concurrence advises and does not decide.
- **Decisions** (approve, send back, withdraw) need the approver. Sending back and withdrawing need a reason. Each decision is also posted as a recorded decision in the item's comment thread, so the discussion and the outcome sit together.
- **Separation of duties:** by default the approver cannot approve their own submission. Small teams can turn this off per workspace, and the record still shows who did both.
- **One open review per item.** A new approval supersedes the previous one, which stays in the history.

## The plan baseline

Approving the plan records a baseline: each item in the plan's slots, with its slot and the revision and content version approved. Approving the plan item itself, its fields, without its contents would not mean much.

- **What it covers:** the baseline lists only the items the approver can see. A reader with more access sees any others marked "not in the approved baseline". The approver is never told that hidden items exist, as with every other view.
- **Later changes:** items added to the plan after approval, taken out of it, or changed show against the baseline. The plan home shows the baseline's date and approver, and the number of items changed since. Each slot card shows Approved, In review or Changed since approval.
- **Status is no longer typed in:** the plan's status field (Draft, In review, Approved, Superseded) follows its reviews and can no longer be set by hand.

## Changed since approval

An approved item is flagged when:

1. the item itself has a newer revision or content version than the one approved, or
2. something it depends on has changed since its approval, found with the existing impact analysis. For example, a task the order lists, or the selected course of action's concept.

When an approved item is first flagged, its owner and approver get one inbox notice: "OPORD 27-01 changed since you approved it". Further edits send nothing until it is approved again. Notices carry the marking of what changed and are shown only to people who can see it.

**What changed:**

- **Fields:** a comparison of the item's revision then and now.
- **Content:** a line-by-line comparison of the version text then and now. The versions-text endpoint already exists.
- **Dependencies:** for a flag from dependencies, the list of changed items, shown only if the reader can see them.

## Screens

- **Item page:** a review panel at the top showing the state, the submitted or approved snapshot, who concurred, the decision and its reason, and the buttons that apply to the reader: Submit, Withdraw, Concur, Non-concur, Approve, Send back.
- **Plan home:** the approval state and baseline in the header, badges on slot cards, a "People" panel for the roles, and step suggestions such as "Submit the selected course of action for approval".
- **Plans page:** each card shows the plan's approval state.
- **Inbox:** gains "Waiting for you" (reviews you need to act on) next to mentions and replies.

## Data

- `plan_roles (plan_id, user_id, role)`: owner, reviewer or approver.
- `reviews (id, object_id, plan_id, state, revision, content_version, level, caveats, submitted_by, submitted_at, approver_id, decided_by, decided_at, reason)`
- `review_opinions (review_id, user_id, opinion, comment_id, created_at)`
- `baseline_items (review_id, object_id, slot, revision, content_version)`: for plan approvals.
- `notifications` is generalized: `comment_id` becomes optional, and it gains `object_id` and `review_id`, with new reasons `review_requested`, `decided` and `changed_since_approval`.
- **Process definitions:** a slot can have `approval: true`. This is an addition, so existing plans stay valid.

## Not covered

- **Digital signatures:** an approval is a record kept by the application, not a cryptographic signature. Deployments that need signed orders can sign exported files with their own PKI. A hook for that comes later.
- **Delegation:** "acting" approvers and alternates come later. Until then, the owner changes the approver.
- **Multi-level approval chains:** for example, a brigade order approved, then forwarded to division. That belongs with cross-team coordination (F3).

## Questions this settles

From [data-model-questions.md](data-model-questions.md), once approved:

- **What is a baseline?** An approved snapshot of the plan's items at given revisions and versions, as above. Branching and merging alternatives (C4) stays open.

## Build order

1. Plan roles, reviews and decisions for items in a plan, with snapshots, audit, the API and tests. **Built.** Existing plans are owned by whoever created them. Decision comments are recorded without notifications until stage 2.
2. The review panel, slot badges, the People panel, "Waiting for you", and plan status that follows its reviews. **Built.** Submitting tells the approver and reviewers; a decision or a withdrawn approval tells the submitter and the plan's owners. Notices about an item are hidden from anyone who cannot see it. A step suggests submitting an item that needs approval before it suggests the step's later slots, such as the warning order that follows the decision. The old status field is retired and kept only for existing data.
3. Plan baselines, the changed-since-approval flags and notices, and the what-changed comparisons. **Built.** Notes from building it:
   - **The baseline is recorded at submission**, so the approver approves exactly the list they were shown. It holds the items both the submitter and the approver can see. Live content that has not changed since its latest version reuses that version rather than saving another.
   - **Dependencies** are what the item depends on through relationships that carry impact, found by running the impact analysis in reverse. For the plan, its own items are compared in the baseline instead. A dependency counts as changed if it has a newer revision or its content was edited after the submission.
   - **Content edits** are noted about a second after typing stops, when the content is indexed. Content not edited since the submission is not loaded to compare it.
   - **Notices go to each person once per approval**, and only for a change they can see: someone who cannot see the first change still hears about a later one. The person who made the change is not told. The first time an approval stops matching, pages showing it are refreshed.
   - **Text comparisons** use each item's plain text. A decision matrix's text leaves out its options, which name other items, so the view says when content changed without its text changing.
   - **Not covered yet:** relationships added or removed after approval, other than items joining or leaving the plan, do not flag an approval.
4. Later: delegation, signing hooks and approval chains.

## Decisions

Agreed as proposed:

- **Viewers can approve.** A commander may have read-only access to the workspace.
- **Separation of duties** is on by default: no one approves their own submission. A workspace admin can turn it off (`PUT /workspaces/:id/settings`).
- **MDMP slots that need approval:** the selected course of action and the operation order. The warning orders could be added.
