# Design: plans and the planning process

Status: approved. Stages 1 to 3 are built; see the build order below.

## Problem

The app is organized by data type. Everything is an "item" in one flat list, created from one generic form. Each editor works well, but nothing says what is being planned, which step the staff is on, or what comes next. Planners work through a process. The app should be organized the same way.

## Summary

- A **plan** becomes an item type and the center of the app. It holds the items produced while planning it.
- A plan follows a **planning process**: a list of steps, each with a purpose and the outputs it produces. The process is data, not code. MDMP is built in and is the default. Organizations can define their own.
- The plan's home page shows the steps. Each step shows its outputs, which ones exist, and a button to create each missing one. Things are created where they belong, already linked to the plan, and often already filled in from earlier steps.
- Steps are guidance, not gates. Staffs iterate, run an abbreviated process, and skip steps. Each step has a status that people set themselves.
- The current flat list stays as a **Browse** view, for searching and for items shared across plans.

## Planning processes

A process definition is a list of steps. Each step has:

- `key`, `label` and a one-line `purpose`
- `outputs`: slots for items. Each slot has a `key`, a `label`, an item type, whether it holds one item or several, and a **recipe** for creating it: a template, and optionally what to fill in from the plan (for example, "options: the plan's courses of action")
- `uses`: slots from earlier steps that this step works on, shown on the step page so people don't have to go looking for them

A slot can be shown again in a later step that uses it. One item can therefore grow across steps. For example, MDMP develops evaluation criteria in mission analysis, then uses them in COA comparison. Both are the same decision matrix: it starts with criteria only, and "Compare courses of action" adds the COAs to it.

**Where definitions live.** Built-in definitions ship in code (`packages/domain`). Custom definitions are stored in the database at an organization or command workspace, and are available to the workspaces below it. Until admin screens exist, custom definitions are added through the API or the seed script; editing them in the app comes later.

**Changing a definition.** A plan records which process and which version it follows. Definitions follow the same rule as item types: steps and slots can be added or retired, but not removed or given a different meaning, so existing plans stay readable.

**Built in.** MDMP (default), and a four-step "Basic" process (Understand, Develop options, Decide, Direct) to show that the steps are not hard-coded and to suit teams that don't use MDMP.

## MDMP, the default

Step names and outputs follow the publicly available FM 5-0.

| Step | Outputs (slot → item type) | Uses |
| --- | --- | --- |
| 1. Receipt of mission | Higher order (document), Initial timeline (spreadsheet), Warning order 1 (document) | |
| 2. Mission analysis | Restated mission and initial intent (mission), Tasks (tasks: specified, implied, essential), Assumptions, Limitations, Risks, Information requirements (CCIR, EEFI), Evaluation criteria (decision matrix, criteria only), Operational environment (map), Mission analysis brief (document), Warning order 2 (document) | Higher order |
| 3. COA development | Courses of action (several) | Restated mission, tasks, operational environment |
| 4. COA analysis (war game) | Decision points, War game record (document) | Courses of action (playback, branches) |
| 5. COA comparison | (fills in the evaluation criteria matrix with the COAs) | Evaluation criteria, courses of action |
| 6. COA approval | Selected COA (a choice among the plan's COAs), Warning order 3 (document) | Comparison result |
| 7. Orders production, dissemination and transition | Operation order (document, from the order template, filled in from the plan and selected COA) | Everything above |

## The plan item

New built-in type `plan`:

- **Kind:** Operation plan, Operation order, Concept plan, Fragmentary order, Other
- **Status:** Draft, In review, Approved, Superseded
- **Process** and version (set at creation)
- **Step status:** not started, in progress or done, for each step
- **Outputs:** for each slot, the items that fill it, including the selected COA
- **H-hour and D-day:** the default for the plan's courses of action

Each item in a plan has an automatic `in_plan` relationship to it, which records the slot it fills, if any: an item can be in a plan without filling a slot, such as a spreadsheet someone made for their own working. Graph queries and impact analysis therefore see plan contents, and there is no second record to keep in step. These relationships change only through the plan. An item can be in more than one plan, for example a shared assumption, and items in no plan stay in Browse. For now an item must be in the same workspace as the plan.

The selected course of action is a slot of its own, filled by choosing one of the plan's courses of action rather than creating one. Taking a course of action out of the plan also unselects it.

Slotted items someone isn't cleared for are left out of what they see, so the plan does not disclose them. The plan's marking covers its own fields, not the items it lists.

## Screens

- **Plans** (workspace home): the workspace's plans, with each plan's kind, status and current step, plus a "New plan" button that asks for title, kind and process (MDMP preselected).
- **Plan home:** opens on everything in the plan, grouped by type, with buttons to create a document, spreadsheet, map, course of action, decision matrix or other item in it, and to add an existing one. Each item shows the slots it fills, linked to their steps. The steps are down the side, each with its status; choosing one shows it in the main area. The main area shows the step's purpose, an output card for each slot (filled: title, status and marking; empty: "Create warning order 1"), the items it uses, and one suggested next action.
- **Opening an item** from a step uses the existing detail page and editors, with a breadcrumb back, for example "OPLAN Ironbridge › COA development › COA 2".
- **Browse:** today's list, search and generic "New item", for everything else.

Creating from a slot runs its recipe. "Add course of action" creates "COA 3" with the plan's H-hour and an empty timeline. "Compare courses of action" adds the plan's COAs to the evaluation criteria matrix. "Create operation order" starts from the order template with the mission, intent and selected COA's concept filled in.

## Questions this settles

From [data-model-questions.md](data-model-questions.md), once approved:

- **Is there a plan item type?** Yes, as above. A workspace can hold several plans.
- **What happens when a COA is selected?** It stays a separate item. The plan records it as the selected COA, and the approved plan's version history is the baseline. Formal approval (C6) is built on this later.
- **One time model or two?** Partly. H-hour and D-day move to the plan, and each COA takes them from its plan unless it sets its own.

The rest stay open, including whether COAs contain tasks.

## Build order

1. Process definitions (MDMP and Basic), the `plan` type, slots as `in_plan` relationships, and step status, with the API and tests. **Built.**
2. Plans page, plan home and step pages, creating from slots, and breadcrumbs into the existing editors. Browse keeps today's view. **Built.** New items need only their title, marking and required fields; the rest is filled in on the item. Steps move to In progress when something is added to them.
3. Recipes that fill in from earlier steps (COA comparison, the operation order), and reseeding the sample exercise as a plan following MDMP. **Built.** Comparison is a step action; the order's concept of operations and tables come from the plan live, rather than being copied in once.
4. Later: editing processes in the app, abbreviated MDMP variants, and approval and notifications.

## Not changing

The editors themselves, access rules, markings, live editing and export stay as they are.
