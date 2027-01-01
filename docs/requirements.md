# Requirements

Condensed from the product requirements specification, draft 0.1. Priorities: **P0** foundational, **P1** high value, **P2** advanced. The [roadmap](roadmap.md) sets the build order.

## Vision

Turn fragmented information, objectives, constraints and resources into coherent military plans that can be evaluated, coordinated, communicated and maintained.

- Plans are connected data, not collections of files.
- Structured and unstructured work are equally supported.
- Collaboration is built in, and repetitive work is automated.
- The full lifecycle is covered, from initial planning through execution and revision.
- AI assists; people keep authority over decisions.

## A. Workspaces and information

- **A1 Workspaces (P0).** Workspaces for organizations, projects, planning teams, exercises and operations. Configurable membership and permissions, nesting, authorized sharing between workspaces, and policies for retention, access and lifecycle.
- **A2 Information repository (P0).** Create, edit, search and organize information with type, metadata, ownership and lifecycle. Relate and reuse it without copies. Trace changes.
- **A3 Information modeling (P0).** Custom types and fields without software development. Validation, required fields, enumerations and relationships. Existing information stays accessible as schemas evolve. Freeform content and templates.
- **A4 Search (P0).** Full-text, metadata and structured search across authorized workspaces, with filters for ownership, type, date, status and organization. Saved searches and views, semantic search and natural-language queries. Results respect authorization.

## B. Documents and artifacts

- **B1 Document editor (P0).** Text, tables, images, diagrams, references and embedded data. Templates, reusable sections, concurrent editing, comments, suggestions, revision history and office export.
- **B2 Document generation (P0).** Generate from plan data with templates and bindings. Preserve formatting, regenerate selectively, allow overrides, and flag missing, outdated or inconsistent information.
- **B3 Presentations (P1).** Slides with layouts, themes, visualizations and live references. Drafts generated from plans. Export to common formats.
- **B4 Diagrams (P1).** A canvas for nodes, shapes, connectors, labels and annotations. Reusable components, concurrent editing, links to plan data, and conversion of elements to structured information.
- **B5 Synchronization (P1).** Track which artifacts depend on which information, show what a change affects, allow review before updating, and separate synchronized from manual content.

## C. Operational planning

- **C1 Planning lifecycle (P0).** Configurable phases and milestones. Plans with status, owner, objectives, scope and review criteria. Responsibilities, deadlines, approvals, and a history of decisions.
- **C2 Objectives and constraints (P0).** Objectives (hierarchical), assumptions, constraints, dependencies and success criteria. Identify conflicts and track whether objectives are satisfied.
- **C3 Decomposition (P1).** Break plans into tasks, activities, milestones and supporting actions, each with owner, status, dependencies and resources. Visualize links to objectives and analyze the impact of higher-level changes.
- **C4 Alternative plans (P1).** Several candidate plans from one baseline, changed independently, compared on configurable criteria, with selected changes merged back.
- **C5 Consistency analysis (P1).** Find missing information, contradictions, schedule or resource conflicts and unresolved dependencies. Configurable rules; findings explain the issue and what it affects.
- **C6 Review and approval (P1).** Reviews by people or groups, comments on specific elements, configurable approval, distinct draft, reviewed, approved and superseded states, and a traceable approved version.

## D. Scenarios and decision support

- **D1 Scenarios (P1).** Alternative assumptions, resources, constraints and conditions against a baseline, isolated from it unless explicitly incorporated.
- **D2 Comparison (P1).** Evaluate plans on weighted criteria, with uncertainty and inspectable evidence. Subjective scores are not presented as fact.
- **D3 Feasibility (P1).** Check plans against resources over time. Identify shortages and incompatible schedules. Separate known constraints from estimates.
- **D4 Simulation (P2).** Repeatable simulation, uncertainty ranges and sensitivity analysis, compared across scenarios.

## E. Geospatial

- **E1 Map (P0).** View datasets; create, edit and organize annotations. Layers with configurable visibility and style. Export in standard formats.
- **E2 Data integration (P1).** Import common vector and raster formats in configurable coordinate systems. Validate imports, record provenance, and link to plan information.
- **E3 Shared objects (P1).** Stable identities referenced across artifacts, traceable changes, visible dependents, and object-level access control.
- **E4 Analysis (P2).** Spatial queries, distance, area, intersection and proximity, combined with other constraints. Reproducible, with sources stated.

## F. Collaboration

- **F1 Real-time collaboration (P0).** Concurrent work on documents, diagrams, maps and structured data. Live updates, visible collaborators, and no silently lost changes.
- **F2 Comments (P0).** Comments on artifacts and elements, mentions, notifications, resolve and reopen. Decisions kept distinct from discussion.
- **F3 Cross-team coordination (P1).** Shared planning interfaces that expose only designated information. Track issues, responsibilities, external dependencies and responses.
- **F4 Notifications (P1).** Subscriptions with configurable urgency and frequency. Summaries of material changes. Assignments kept distinct from updates. Links to what is affected.

## G. AI and automation

- **G1 Assistant (P1).** Answers questions from authorized context, cites inspectable sources, and separates known information from inference.
- **G2 Drafting (P1).** Editable drafts of sections, summaries, diagrams and slides from approved sources. Never approves or publishes automatically.
- **G3 Plan analysis (P1).** Finds gaps, contradictions and unsupported assumptions. Separates rule-based from AI findings. Users accept, reject or investigate.
- **G4 Workflows (P2).** Defined triggers and actions, approval of consequential changes, execution history and administrator controls.
- **G5 Agents (P2).** Explicit responsibilities and permitted actions. Inspectable, attributable and stoppable. No bypass of authorization or approval.

## H. Execution

- **H1 Transition (P1).** Approved tasks become tracked activities, assignments are communicated, and the approved baseline is preserved.
- **H2 Monitoring (P1).** Progress against plan, overdue and blocked activities, metrics, milestones, and deviations with causes.
- **H3 Replanning (P2).** Revise plans as conditions change, compare with the baseline, approve, and keep the rationale.

## I. Extensibility

- **I1 Public API (P0).** Versioned, documented CRUD, search and relationship traversal, with authorization, usage monitoring and rate limits.
- **I2 Integrations (P1).** Scheduled and event-driven synchronization, field mapping, failure reporting, source attribution and history.
- **I3 Extensions (P1).** New artifact types and modules on shared identity, permissions and data. Configurable UI placement, explicit capabilities and isolated failures.

## J. Governance

- **J1 Version history (P0).** Compare and restore versions subject to authorization, with authors, timestamps and preserved relationships.
- **J2 Audit trail (P0).** Actor, time, action and resource for significant and administrative actions. Protected from modification, with configurable retention.
- **J3 Data lifecycle (P1).** Retention, archival, obsolete and superseded states, and controlled, audited deletion.

## K. Security and deployment

- **K1 Identity and access (P0).** Enterprise identity providers, multifactor authentication, and permissions by organization, workspace, artifact and action. Evaluated on the server, with revocation.
- **K2 Information protection (P0).** Encryption in transit and at rest, configurable classification and handling, AI processing that respects both, and security audit records.
- **K3 Deployment (P1).** Cloud and isolated environments, deployment-specific integrations, controlled updates, monitoring and health reporting.
- **K4 Offline use (P2).** Designated information available offline and marked as possibly stale. Edits reconciled on reconnection. Controlled by administrators.

## Nonfunctional targets

Proposed targets, not commitments.

| ID | Area | Target |
| --- | --- | --- |
| NFR1 | UI response | 95% of normal interactions under 300 ms |
| NFR2 | Search | 95% of typical searches under 2 seconds |
| NFR3 | Collaboration | Updates visible in under 1 second |
| NFR4 | Availability | 99.9% monthly for hosted production |
| NFR5 | Durability | No acknowledged write lost in normal failover |
| NFR6 | Scale | Thousands of concurrent users per deployment |
| NFR7 | Accessibility | Keyboard navigation and WCAG 2.2 AA |
| NFR8 | Observability | Metrics, traces, logs and health indicators |
| NFR9 | Recovery | Tested backup, recovery and failover |
| NFR10 | Maintainability | Major services deploy and scale independently |
| NFR11 | Interoperability | Documented open formats |
| NFR12 | Security | Automated vulnerability scanning and regular testing |

## Guiding ideas

- **Planning graph.** Artifacts are views of one graph of objectives, tasks, resources, assumptions, decisions and places.
- **Universal canvas.** Mix content types in one workspace, and switch between visual, tabular and narrative views without copying data.
- **AI-native workflows.** Delegate bounded tasks, review proposed changes, and keep a record of actions.
- **Change impact analysis.** See what depends on any element, with the most significant effects first.
- **Decision provenance.** Reconstruct a decision as it stood at the time: alternatives, evidence, assumptions, people, approvals and rationale.

## Decisions made since the draft

- Spreadsheets with formulas and plan data are included; see [spreadsheets](spreadsheets.md).
- Military concepts are part of the core, not an optional module.
- The system starts as one deployable application. NFR10 is deferred; see [architecture](architecture.md).
