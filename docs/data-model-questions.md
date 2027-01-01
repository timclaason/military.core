# Open data model questions

Questions to settle before the model grows further. Each one affects stored data, so changing the answer later means migrating plans that people have already built. Settle them as decisions, record each one in [architecture.md](architecture.md), and remove it from this list.

## Plans, courses of action and tasks

Decided: there is a plan type, and selecting a course of action records it on the plan. See "Plans follow a configurable planning process" in [architecture.md](architecture.md).


- [ ] **Do courses of action contain tasks?** Today a task can be linked to a course of action with "is part of", and the timeline holds unit moves and appearances separately, so nothing keeps the two consistent. Options: tasks belong to one course of action; tasks are shared and each course of action schedules them; or timeline steps become tasks. Decide whether branches can add, drop or change tasks.
- [ ] **What is a baseline, and how do alternatives branch from it?** Partly answered: an approved plan baseline is the plan's items at the revisions and content versions submitted ([review-and-approval.md](review-and-approval.md)). Branching alternatives remains open. A course of action can be copied today, but there is no record of what it was copied from, and no way to merge selected changes back (C4). Decide whether alternatives are copies, overlays of changes, or versions of one item.
- [ ] **Are enemy courses of action the same type?** For example, the most likely and most dangerous enemy courses of action. Decide whether they are a field on the course of action, a separate type, or hostile units within each friendly course of action.

## Time

- [ ] **One time model or two?** Plans now have H-hour and D-day fields, and a course of action created in a plan copies the plan's H-hour, but later changes to the plan's H-hour do not reach it. Tasks, phases and decision points store absolute date-times; timelines store minutes from H-hour. Decide whether H-hour and D-day belong to the plan rather than each course of action, and whether items can be scheduled relative to them.
- [ ] **Are phases defined by time or by conditions?** Phases have start and end times but no entry or exit conditions, and are not connected to timelines.
- [ ] **Do control measures and boundaries change over time?** A phase line may only apply in one phase. Today a timeline can hide or show an item, but its shape cannot change.

## Units and resources

- [ ] **How does task organization change?** Command relationships are a single field on the unit, and hierarchy is a static "is subordinate to" link. Real task organization changes by phase and by course of action.
- [ ] **Where is a unit?** A unit has one location in the plan, and each timeline moves it separately. Decide whether the plan location means current position, starting position, or something else, and how reported positions in execution fit in.
- [ ] **How are resources tracked over time?** Feasibility checks (D3) need quantities by time and location, not one quantity per item.

## Decisions and information

- [ ] **How do decision points, information requirements and branches connect?** A branch can name a decision point, and an information requirement can inform one. Named and target areas of interest are control measure categories only. Decide whether to model a decision support matrix explicitly.

## Identity and interoperability

- [ ] **Which external standards should the model map to?** Candidates include C2SIM and MSDL for scenarios and courses of action, MIP and JC3IEDM for information exchange, and MIL-STD-2525 and APP-6 for symbols (already used). Decide which matter for import and export, and whether to borrow their concepts now.
- [ ] **How do items relate across workspaces?** Copying a plan item, or sharing it with another team (F3), needs a rule for whether it is copied or referenced, and which copy is authoritative.
