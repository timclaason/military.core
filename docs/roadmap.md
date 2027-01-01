# Roadmap

Acceptance criteria are written for each milestone as it begins. Requirement IDs refer to [requirements.md](requirements.md).

Open questions about the data model are listed in [data-model-questions.md](data-model-questions.md). Settle them before the milestones that depend on them.

## 1. Shared information model (built)

Covers the core of A1–A4, C2, I1, J1, J2, K1, K2 and change impact analysis.

Known gaps within those requirements:

- Administration is built: sign-in, people and access, workspaces, caveats, types and the audit log ([sign-in-and-admin.md](sign-in-and-admin.md)). Still to come: claim-based clearance, provisioning, back-channel sign-out, and an editor for planning processes
- Assigned owners, and search filters for owner, date and status
- Saved searches, semantic search and natural-language search
- Item templates, retention policies and configurable audit retention
- Permissions on individual items beyond markings
- API usage monitoring

## 2. Documents, spreadsheets and live collaboration (built)

Covers the core of B1, B2, F1 and F2, plus [spreadsheets](spreadsheets.md), which were added after the draft.

Known gaps within those requirements:

- Images, suggested changes and reusable sections in documents
- Marking individual paragraphs (a marking applies to the whole document)
- Overriding a plan value inside a document while keeping the link to it
- Flagging missing or inconsistent information in generated documents
- Comparing two versions side by side
- Spreadsheet file import, charts, sorting, filtering, multiple sheets and adjustable column widths
- Live presence on plan items (their changes already appear without a refresh)
- Live editing across several server processes

## 3. Maps (built)

Covers the core of E1, and the parts of E2 and E3 it needs.

Known gaps within those requirements:

- Diagrams and a freeform canvas (B4)
- Drawing control measures with their standard MIL-STD-2525 graphics; they appear as plain lines and areas
- MGRS grid lines on the map, and coordinate systems other than MGRS and WGS 84
- Importing imagery, shapefiles, or styles from KML
- Vector tiles, terrain and 3D
- Turning an imported shape into a plan item
- Showing how a map looked at an earlier time

## 4. Courses of action (in progress)

Built: decision matrices with weighted criteria, score ranges, evidence, sensitivity to weights and a recorded recommendation (D2); timelines that play on the map, branches and sequels at decision points, side-by-side comparison of two courses of action, rehearsals others can follow, a check for overlapping moves, and synchronization matrix and timed KML export. Covers D2 and part of C4 and C5.

Still to do in this milestone:

- Criteria templates shared across a workspace, and scores entered separately by each planner and then combined
- Notifications when a course of action's items change outside an approval (F4); approvals are covered by review and approval
- More consistency checks (C5): units in two places, tasks outside their phase, resources over time
- Tasks, phases and decision times on the timeline, rather than only moves and appearances
- Moving lines and areas, such as a phase line that shifts, and shapes from maps shown during playback
- Merging selected changes back into the plan (C4)
- Video export of a playback

## 5. Plans and the planning process (built)

Design: [planning-process.md](planning-process.md). Configurable planning processes with MDMP as the default; the plan type, slots and step status; the Plans page and plan home, where each step shows what it produces, creates it in place and suggests what to do next; documents and courses of action that start from their plan; comparing the plan's courses of action from the comparison step; and a sample plan.

Later: editing processes in the app (with the admin screens), moving a plan to a newer version of its process, abbreviated MDMP, and approval and notifications (C6, F4).

## 6. Planning lifecycle

Built: review and approval (C6, F4). Design: [review-and-approval.md](review-and-approval.md). Built: plan roles, submissions with exact snapshots, concurrence, decisions with reasons, withdrawal, and separation of duties, through the API (stage 1); the review panel, approval badges, the plan's People, "Waiting for you" and review notices in the inbox, with the plan's status following its reviews (stage 2); plan baselines, "changed since approval" flags and notices, and comparisons of fields, text, dependencies and the baseline (stage 3). Later: delegation, signing hooks and approval chains.

C1, C3, B5. Configurable phases and milestones, plan status and ownership, and review before synchronized content updates.

## 7. AI assistance

G1–G3. Works with locally hosted models, sees only what the user may see, cites sources, and never approves or publishes.

## Later

Presentations (B3), scenarios and feasibility (D), geospatial analysis (E4), cross-team coordination (F3), AI workflows and agents (G4, G5), execution (H), integrations and extensions (I2, I3), lifecycle policies (J3), deployment packaging (K3) and offline use (K4).
