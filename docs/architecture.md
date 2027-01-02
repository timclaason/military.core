# Architecture

## Mandate

military.core is a forkable application built from separable packages. Every change must keep both ways of using it working:

- **Fork the app.** `apps/server` and `apps/web` together are a complete planning application. A fork can change them freely.
- **Build your own.** Each package in `packages/` can be installed and used on its own, without the app and without the packages it does not depend on: only the types (`domain`, `api`), a client, the services, the HTTP plugin, or the editors.

In practice:

- **Layers depend only upward.** A package depends only on the layers above it and declares everything it imports. `test/boundaries.test.ts` enforces this.
- **The app uses only public exports.** When the app needs something, the package that has it exports it, so anyone building their own app can use it too.
- **Terms are configuration, not code.** Levels, item types, relationships, processes, workspace kinds and templates come from a vocabulary given to `connect`; the military one is the default. Code reads them from the vocabulary rather than from constants, so an installation can change them without forking. See [vocabulary.md](vocabulary.md).
- **Each definition lives in one place.** The military concepts are in `domain`, and what the API accepts and returns is in `api`. The server is checked against that contract at compile time (`packages/core/test/contract.ts`), so nothing is redefined downstream.
- **Frameworks stay at the edges.** `domain`, `api`, `client` and `core` work without React or Fastify. Framework code lives in `fastify`, `react` and the apps.
- **Packages work when installed.** `npm run check:packages` installs the packed packages into a new project and uses them there.

When a change would help one way of using the project at the cost of the other, it needs another design.

## Shape

One TypeScript application in layers, each usable without the ones below it:

| Package | Depends on | Contents |
| --- | --- | --- |
| `@military/domain` | | Types, markings, relationship rules, planning processes, validation |
| `@military/content` | domain | Document, spreadsheet, map, course of action and decision matrix models, and formulas |
| `@military/api` | domain, content | The API contract: the route table, request schemas, response types, the live editing protocol |
| `@military/client` | api, domain | A client for the API and live editing, with no UI framework |
| `@military/core` | domain, content, api | The services: access checks, plan items, plans, reviews, comments, audit, exports, live rooms, the database |
| `@military/fastify` | api, core | The REST API, live editing socket and sign-in, as a Fastify plugin |
| `apps/server` | fastify | The server you run: the plugin, security headers, the web app, settings from the environment |
| `@military/react` | client, api, content, domain | The five editors, their hooks and styles |
| `apps/web` | react, client | The browser app: plans, items, sharing, review, administration |

`test/boundaries.test.ts` keeps it that way: a package may import only what its `package.json` declares, and depend only on the layers above it. Core may not use Fastify, `ws` or the sign-in libraries. PostgreSQL is the only required service, so the application can run in an isolated network.

It is a single deployable server on purpose. The requirements ask for independently scalable services (NFR10), but starting there would make the project harder to fork and run. Modules can be split out when load calls for it.

Node runs the server's TypeScript directly, so there is no server build step.

### Packages run from source here and from `dist/` elsewhere

Each package's export map has three conditions: `@military/source` points at its TypeScript, `types` at its declarations in `dist/`, and `default` at its JavaScript in `dist/`. This repo asks for `@military/source` everywhere (the TypeScript configs, Vite, Vitest and `node --conditions` in the server scripts), so nothing needs building during development. Anyone installing the packages gets `dist/`.

`npm run build:packages` builds `dist/` in dependency order, each package against the declarations of the ones before it, and copies what `tsc` does not (stylesheets, the database migrations, `LICENSE` and `NOTICE`). `npm run check:packages`, which CI runs, packs them, installs the tarballs into a new project, runs a server and a live editing script from them, type-checks code that uses every package with library checking on, and bundles the React editors with Vite.

## Decisions

### The services do not depend on a web framework

`packages/core` (`@military/core`) holds everything the API does, as functions that take a database and the acting person: `objects.getObject(db, actor, id)`, `reviews.submit(db, actor, live, planId, input)`. They check access themselves, so a caller cannot skip it. `@military/fastify` only parses requests, authenticates, and calls them. Another server, a job or a command-line tool can use the same functions with the same rules.

Live editing rooms (`Live`) accept any socket with the members in `LiveSocket`, such as one from `ws`, and any logger shaped like Pino. Sign-in stays in the HTTP layer: core has the session and user records, `@military/fastify` has cookies, OpenID Connect and bearer tokens.

### The HTTP API is a plugin

`@military/fastify` adds the whole API to an existing Fastify server with `app.register(militaryApi, { db, auth })`. It is encapsulated: its validation, error handling and rate limit (600 requests a minute per client, or `rateLimit: false`) apply only to its own routes. It uses the host's `@fastify/websocket` if there is one. Give it a `live` instance to share the live rooms with your own code. It must be registered without a prefix, because the web app and the sign-in callback expect its paths.

`apps/server` is one such host. It adds what depends on the deployment: the content security policy and other security headers, the built web app, `/healthz`, and settings read from the environment.

### Clients and editors can be used without the app

- **`@military/client`** talks to the API from a browser or Node. `createClient({ baseUrl, credentials })` signs requests with the session cookie, a bearer token, or the development user, and throws `RequestError` with the server's field problems. `LiveClient` keeps one WebSocket for all open content, reconnects, and resends edits made while disconnected; `unsaved` says whether closing now would lose any.
- **`@military/react`** holds the document, spreadsheet, decision matrix, map and course of action editors. Wrap them in `MilitaryProvider` with a client and a started `LiveClient`, and in a `PlanContext` that says which plan items the reader can see. Import `@military/react/styles.css`; its colours are custom properties an app can override. The map and course of action editors have their own entry points (`@military/react/map`, `@military/react/course-of-action`) because MapLibre is large; load them on demand, and call MapLibre's `setWorkerUrl` first if your content security policy needs the worker served from your own origin (see `apps/web/src/maps.ts`). React, Yjs and MapLibre are peer dependencies, so the app and the editors share one copy.

### The API contract is its own package

`packages/api` (`@military/api`) defines what the API accepts and returns, so other clients and servers can use it without the rest of the application:

- **Routes** are one table, `routes` in `@military/api/routes`: each gives a method, a path, the names of its request schemas and its response type. The plugin registers every route from it with `handle`, which fails to compile when a handler returns something other than the route's response. The client sends requests with `client.call(routes.plan, { params: { id } })`, typed from the same entry. Each route's key is its OpenAPI operation ID. The table names schemas by key rather than holding them, so browser code can import it without loading Zod. `packages/fastify/test/routes.test.ts` checks that the plugin serves exactly the table.
- **Requests** are Zod schemas (`bodies`, `queries`, `params`). The server validates with them and builds `/openapi.json` from them. `Body<'createObject'>` is what a client sends; `ParsedBody<'createObject'>` is what the server receives, with defaults filled in.
- **Responses** are TypeScript types in their JSON form, with times as strings. `packages/core/test/contract.ts` checks at compile time that each service returns exactly those fields, so `npm run typecheck` fails when the server and the contract drift apart.
- **The live editing protocol** (frame codes, events, the largest frame) and the header names are in `@military/api/protocol`, which has no dependencies. Browser code imports values from there so Zod stays out of the bundle; types can come from the package root.

### Plans are a graph

Everything in a plan is an *object* with a type, a title, field values and a marking. *Relationships* connect objects and carry meaning: each kind states which types it can join and which end is affected when the other changes. Impact analysis follows those directions. Documents, spreadsheets, maps and courses of action are objects too, so they get markings, relationships and search like everything else. They reference plan objects rather than copy them, and future diagrams should do the same.

Objects and relationships live in ordinary PostgreSQL tables, with field values in a JSON column. A separate graph database would add an operational dependency without a clear need yet.

### The terms are a vocabulary

The built-in types, relationships, processes, levels, workspace kinds and templates form a *vocabulary* (`packages/domain/src/vocabulary.ts`). The military one is the default, and an installation can use another without forking: see [vocabulary.md](vocabulary.md). The services read it from the database connection, which every service already takes, so it needs no extra parameter and no global state, and two servers in one process can use different terms. The browser loads it from `GET /vocabulary`. Some types and relationships are used by the application's own code, so a vocabulary can relabel them but not remove them.

Workspace admins can add custom types as data. Fields can be added or retired but not removed or changed to another kind, and a list of choices can grow but not lose a choice, so stored information stays readable.

### Access is decided on the server, per request

To see an object, a user must have access to its plan, or belong to its workspace if it is in no plan, and must hold at least its classification level and every caveat on it. [Plans are shared](#plans-are-shared) explains plan access.

- Membership is not inherited from a parent workspace, and system administrators have no bypass.
- Items a user cannot see are reported as not found, so their existence is not disclosed.
- Relationships appear only if both ends are visible. Impact analysis does not pass through hidden objects, and its results always carry the same notice about completeness.
- Levels are ranked in the vocabulary's order. A level it lacks fails closed: nobody can read an item at that level, and a person at that level can read nothing. The API refuses to start on a database holding such a level.
- Users cannot apply a marking above their own access. Lowering one needs a workspace admin and a stated reason.
- Clearance and roles are read from the database on each request, not from the sign-in token, so revocation is immediate.
- **Browser sign-in uses the server as the OpenID Connect client.** The browser holds only a session cookie its scripts cannot read (`HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-`), and the database holds only the hash of the session ID. Changes made with the cookie must also carry the app's origin and a custom header. Live connections remember their session, and close when it ends or the person is disabled. Design: [sign-in-and-admin.md](sign-in-and-admin.md).
- Every response carries a strict content security policy: scripts only from the app itself, and no framing.

Every query that returns objects or anything derived from them must use `visible()` in `packages/core/src/access.ts`. Changes check the person's role on the item with `requireItemRole`.

Caveats are treated as opaque labels. Rules such as `REL TO` country lists are not interpreted. People can be granted only caveats in the list a security officer keeps.

No one grants access they lack, and no one changes their own: clearance is set by security officers, never above their own level or with a caveat they do not hold, and system roles by system administrators. Every change records a reason in the audit log.

### Plans are shared

Each item belongs to at most one plan, its *home* (`objects.plan_id`). A plan's home is itself. Other plans can hold the item too, but they do not decide who sees it. Items with no home plan, such as units kept for the whole workspace, are seen by the workspace's members.

A plan is shared with people, groups or workspaces, each with a role: *can view*, *can edit* or *can manage*. These use the workspace roles viewer, editor and admin, so the rest of the code has one set of roles.

- **New plans are private.** Only the creator can see one until they share it, unless they choose "everyone in the workspace" when creating it. Plans made before sharing existed were shared with their workspace, so nothing changed for them.
- **A person's role is the highest role any grant gives them.** The database works it out in `plan_role()`. Sharing with a workspace gives each member the lower of the grant's role and their role in the workspace, so a workspace viewer stays a viewer on a plan the workspace can edit.
- **Groups belong to an organisation**, a top-level workspace. Its admins create them and choose who is in them. A plan can be shared only with people, groups and workspaces in its own organisation.
- **Guests.** Someone given a plan without being a member of its workspace sees that workspace in their list with no role. There they see only the plans shared with them.
- **Sharing does not change markings.** Everyone still sees only what their clearance and caveats allow. System administrators and workspace admins get no access through their role.
- **A plan always keeps someone who can manage it.** Removing a grant, changing a role, or removing someone from a group or workspace is refused if it would leave no one who can manage a plan.
- **Plan roles cover what people do with plans.** Reviewers and approvers must be able to see the plan. Comment notifications, mentions and live editing follow the same rules.
- Every sharing change is recorded in the audit log as `plan.sharing_changed`.

### History is kept

Each save writes a complete revision with its own marking. Lowering an object's marking therefore does not expose earlier content, and restoring a revision brings its marking back. Removed relationships and deleted objects are kept in the database but no longer shown.

Saves state the revision they started from. If it is out of date, the server refuses and returns the current version.

### Live editing merges changes

Documents, spreadsheets, maps and course of action timelines are [Yjs](https://github.com/yjs/yjs) documents, which merge simultaneous and offline edits without a conflict step. If two people change the same spreadsheet cell at the same moment, one value wins; both see who else is in a cell.

- Edits travel over one WebSocket per browser tab, opened with a single-use ticket. The protocol is described in `packages/api/src/protocol.ts`, and the rooms are in `packages/core/src/live.ts`.
- An edit is stored in PostgreSQL before its author sees "Saved". Unsent edits stay in the open tab and are sent on reconnection; closing the tab loses them, after a warning.
- Permissions are checked when content is opened, again whenever access or markings change through the API, and every five seconds. Changes made directly in the database can therefore take a few seconds to apply. People who lose access are cut off, but nothing can recall what their browser already received.
- The server sets the name shown for each collaborator, so nobody can appear as someone else.
- Versions are saved after each editing session, every ten minutes during long ones, and on request. Like revisions, they keep the marking they were saved under. So do comments.

Live rooms are held in the memory of one server process. Several servers can share a database without losing edits, but people on different servers would not see each other's edits live. Run one server until a shared message channel is added.

### References show each reader what they may see

A document or spreadsheet stores only the ID of a plan item, never its value. Each reader's own access decides whether they see the value or a placeholder. Exports work the same way: they contain what the person exporting can see, and are marked with the highest marking among the contents.

Directly inserted plan values create a `references` relationship, so documents appear in impact analysis. Plan lists always show current data but do not create relationships to every item in them.

### Maps show the plan, and drawings stay on the map

A map draws every plan item the reader can see that has a location or shape. Moving one on the map saves the item itself, with a revision, so it moves in every document, spreadsheet and map that uses it. That save is immediate and is undone from the item's history, not with the map's Undo button.

Shapes drawn or imported on a map belong to that map and carry its marking. They sit on layers that keep a record of the file they came from. Everyone with the map open shares its layer visibility; viewers can change it for themselves only.

- Positions are WGS 84. Point locations on plan items are stored as MGRS, and lines and areas as GeoJSON coordinates. MGRS does not cover the polar regions here.
- The browser contacts no outside server unless `MAP_TILES_URL` is set, because tile requests reveal the area someone is looking at.
- A map holds up to 5,000 shapes, and labels at most a few hundred at once.

### Courses of action are timelines over the plan

A course of action holds a timeline in minutes from H-hour. Each step points to a plan item: a *move* takes it along a route, and a *show* step limits when it appears. Like a map, a timeline never changes the plan. Moving a unit in one course of action does not move it in the plan or in other courses of action. Its steps create `references` relationships, so changing a unit flags the courses of action that use it.

- **Branches** begin at a moment on their parent line, usually at a decision point. Branches at the same decision are alternatives. Taking one replaces the parent's steps from that moment, but only for the items the branch moves or shows; everything else carries on. A sequel is a branch at the end of a line.
- **A move starts wherever the item is** when it begins, so changing an earlier step changes the later ones. The route stores only waypoints.
- **Playback is computed in the browser** from the timeline and each reader's own view of the plan. Items a reader cannot see are not drawn, and their steps are counted but not shown.
- **Rehearsals:** each person shares their place in the timeline with others in the room, and anyone can follow them. This is presence, not content, so it is not saved.

The logic is in `packages/content/src/coa.ts` and is covered by unit tests; the player is `packages/react/src/CoaEditor.tsx`.

### Decision matrices keep judgment visible

A decision matrix scores courses of action against weighted criteria. Its content points to the courses of action and to the plan items cited as evidence, so they appear in impact analysis. Each score can have a range, a reason and evidence, and the result is worded so it never claims more than the scores support:

- A course of action leads only when every score is entered and the top totals are not tied.
- The lead is called clear only if it holds with every score at the edge of its range.
- For each criterion, the matrix reports the weight at which another course of action would take the lead, if any.
- The recommendation is recorded separately from the totals. If it differs from the highest total, the editor asks for the reason.

The calculations are in `packages/content/src/matrix.ts`.

### Plans follow a configurable planning process

A plan is an item type, and the container for the work on it: any item can be in a plan, including documents, spreadsheets, maps, courses of action and decision matrices. A plan also follows a planning process: steps, each with output slots for the items it produces. Filling a slot is one way an item comes to be in the plan, not the only one. MDMP is built in and is the default in the military vocabulary; another vocabulary sets its own processes and default. A workspace can define its own processes through the API, and workspaces below it can use them.

- **A plan keeps a copy of its process definition**, so changing a process never changes a plan already following it. Definitions may add or retire steps and slots, but not remove them, change a slot's type, or reduce it from several items to one, so plans can later move to a newer version.
- **Plan contents are relationships.** An item in a plan has an `in_plan` relationship to it: one for each slot it fills, or one with no slot if it fills none. Plan contents therefore appear in impact analysis and keep their history. These relationships change only through the plan's API. Filling a slot replaces an item's slotless relationship; taking it out of its last slot leaves it in the plan without one; taking it out of the plan removes them all. A plan's baseline records a slotless item with an empty slot.
- **Items can be in several plans**, and in several slots of one plan. The selected course of action is a slot filled by choosing one of the plan's courses of action, so taking a course of action out of the plan also unselects it.
- **Readers see only the plan items they may see.** A single-item slot refuses a second item only when the first is visible to the person adding it; refusing because of a hidden one would disclose it.
- **Steps guide, they do not block.** Each step has a status that people set in any order, and slots can be filled at any time.
- **New items start from the plan.** A document created in a plan lists the plan's items in its tables, for each type the process has a slot for or the plan holds, and the workspace's items for other types, such as units. Its slot values, such as the concept of operations in an order, show the selected course of action's field live, so they follow later changes. A course of action created in a plan takes the plan's H-hour.
- **Steps can have actions.** The only kind so far adds the items in one slot to a decision matrix in another as options, such as the plan's courses of action to its evaluation criteria. It adds each item once, and the plan reports what it would add, so the step can suggest it.

The plan type and its process together settle whether there is a plan type and what selecting a course of action does: the course of action stays a separate item and the plan records the choice.

### Approvals cover exactly what was submitted

The plan's owners submit the plan, or an item in it, to the plan's one approver. Reviewers record concurrence, and the approver approves or sends it back with a reason. Design: [review-and-approval.md](review-and-approval.md).

- **A submission records the item's revision**, and for live content it saves a version, so the approval names exactly what was approved. Nothing is locked: later changes are reported as "changed since submitted" or "since approval", by comparing revisions and content snapshots.
- **Authority comes from the plan, not the workspace role.** The approver can be someone who can only view the plan, and must be cleared for the item when it is submitted. By default no one approves their own submission; a workspace admin can allow it.
- **Decisions are recorded twice:** in the audit log, and as a decision comment in the item's thread under the item's marking. Reviews carry the item's marking at submission and are hidden from readers who cannot see the item.
- **A plan's status is worked out from its own reviews when it is read**, not stored: in review while one is open, otherwise approved while an approval stands, otherwise the latest send-back or withdrawal, otherwise draft.
- **Review notices share the inbox with comment notices.** A notice is about either a comment or a review, never both, and is shown only while the reader can see the item.
- **Whether an approval still matches is worked out when it is read**, by comparing revisions, content versions, the plan's baseline and what the item depends on, limited to what the reader can see. Two readers can therefore see different counts. A separate check after each change sends the "changed since approval" notices; it sees everything, but tells each person only about changes they can see.

### The audit log is append-only

The database rejects changes to audit events, and each event includes a hash of the one before. `GET /api/v1/audit/verify` checks the chain. Events never contain titles or field values. When the log is read (`GET /api/v1/admin/audit`), titles are looked up for the items the reader can see, so the log shows no more than the reader could open. System administrators read every event; workspace admins read their workspaces' events, and none of the deployment-wide ones such as sign-ins and clearance changes.

Limits: a database owner could remove the newest events, or rewrite the whole chain, without detection. Deployments that need stronger guarantees should also ship events to a separate system. Recording events in strict order also means audited writes run one at a time at the end of each transaction, which will need attention at high write rates.

## Not handled by the application

- **Encryption:** terminate TLS in front of the server, and use encrypted storage and an encrypted database connection.
- **Multifactor authentication:** enforced by the identity provider.
- **Rate limits** are per server process.
