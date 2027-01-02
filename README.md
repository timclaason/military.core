# military.core

An open source foundation for military planning applications, meant to be forked and extended.

**Use it either way:** fork the complete app and change it, or build your own app from its parts. The types, the API contract, the client, the services, the HTTP API and the editors are separate packages, each usable without the others. Keeping both ways working is the project's [core mandate](docs/architecture.md#mandate).

A plan is stored as connected data: missions, objectives, tasks, units, courses of action, decision points, risks and the relationships between them. Change one item and you can see what else needs review.

> **Status: early development.** The shared information model, documents, spreadsheets, maps, animated courses of action and live collaboration work. Review and approval of plans, and single sign-on through an OpenID Connect identity provider, work. Diagrams and AI are not built yet; see the [roadmap](docs/roadmap.md).
>
> **Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.

## Try it

You need Node.js 24 or later. No database is required for local development.

```sh
npm install
npm run seed   # loads a fictional exercise
npm run dev    # API on port 3000, UI on http://127.0.0.1:5173
```

The app opens on the workspace's plans. The sample "OPLAN 27-01 Granite Ford" follows MDMP and is at COA comparison; each step shows what it produces and what to do next, and step 7 holds the draft order, whose concept of operations follows the selected course of action. Browse lists every item in the workspace. Use the "Signed in as" menu to see how the same plan looks to people with different access. To see live collaboration, open the same document in a private window as someone else. To see a course of action play, open "COA 1: Northern approach" in Browse and press Play. To start over, stop the server, delete `.data/`, and seed again.

## What works today

- Built-in military types, with MGRS coordinates and MIL-STD-2525 unit symbols
- Custom types defined through the API, without code changes
- Typed relationships and change impact analysis
- Documents edited by several people at once, with operation order and warning order templates, values and lists that stay current with the plan, and Word-compatible export
- Spreadsheets edited by several people at once, with formulas, live plan values, and `.xlsx` and `.csv` export
- Maps edited by several people at once, showing plan items as military symbols and shapes, with drawing layers, MGRS entry, GeoJSON and KML import, and export to both
- Courses of action that play out on the map over time, with contingency branches at decision points, sequels, side-by-side comparison, rehearsals that others can follow, and synchronization matrix (`.csv`) and timed route (`.kml`) export
- Decision matrices that score courses of action on weighted criteria, with a range and reasons for each score, linked evidence, a check of how sensitive the result is to the weights, a recorded recommendation, and Word and Excel export
- Plans that follow a planning process, MDMP by default or one an organization defines: each step shows what it produces, creates it in place, and suggests what to do next
- Review and approval of a plan and its items, with named reviewers and approver, approvals of exact versions, and reasons recorded shown on each item and in a "Waiting for you" list in the inbox, approved plan baselines, and notices and comparisons when something changes after approval
- Comments, recorded decisions, mentions and an inbox
- Workspaces with viewer, editor and admin roles
- Plans that hold their documents, spreadsheets, maps and other items, private to their creator until shared with people, groups or whole workspaces
- Classification levels and caveats, enforced on the server for reads, search, relationships, impact, history, live editing and exports
- Revision history with restore, and edit conflicts that never overwrite someone else's work
- A tamper-evident audit log
- A versioned REST API, described at `/openapi.json`

## Layout

| Path | Contents |
| --- | --- |
| `packages/domain` | Item types, relationship rules, markings and validation, and the vocabulary of terms (military by default), shared by server and UI |
| `packages/content` | Document, spreadsheet, map, course of action and decision matrix models, templates and the formula language |
| `packages/api` | The API contract: the route table, request schemas, response types and the live editing protocol, for the server and any client |
| `packages/client` | A client for the API and live editing, without a UI framework, for browsers and Node |
| `packages/core` | The services behind the API: access checks, plan items, plans, reviews, comments, audit, exports, live editing rooms and the database, with no web framework |
| `packages/fastify` | The REST API, live editing socket and sign-in as a Fastify plugin, to add to any Fastify server |
| `packages/react` | React editors for documents, spreadsheets, maps, courses of action and decision matrices, with their hooks and styles |
| `apps/server` | The server you run: the plugin, plus security headers, the built web app and settings from the environment |
| `apps/web` | The browser app: plans, items, review, administration, built on `packages/react` |
| `docs` | [Requirements](docs/requirements.md), [architecture](docs/architecture.md), [vocabulary](docs/vocabulary.md), [spreadsheets](docs/spreadsheets.md), [roadmap](docs/roadmap.md) and [open data model questions](docs/data-model-questions.md) |

You can use any of the packages on its own, without the rest: see the README in each. They run from source inside this repo; `npm run build:packages` compiles them to `dist/` for publishing, and `npm run check:packages` installs the packed tarballs into a new project and checks that they work there.

To adapt the terms for your organization (levels, item types, relationships, planning processes, workspace kinds and document templates), set `VOCABULARY_FILE`; no fork is needed. See [docs/vocabulary.md](docs/vocabulary.md).

## Checks

```sh
npm run typecheck
npm test
npm run build
npm run test:browser     # the web app in Chromium; first run: npx playwright install chromium
npm run check:packages   # needs the npm registry or its cache
```

The browser tests start their own servers on new embedded databases: one on the sample exercise, one with a non-military vocabulary. They need ports 3210, 3211, 5210 and 5211 free.

`test/boundaries.test.ts` fails if a package imports something its `package.json` does not declare, or depends on a layer below it. Tests use an embedded database. To run them against PostgreSQL, set `TEST_DATABASE_URL` to an empty database.

## Map backgrounds

Maps come with a simple world outline and make no requests to other servers. For a detailed background, set `MAP_TILES_URL` to a raster tile server. Whoever runs that server can see which areas your users look at, so host it yourself if that matters. See [.env.example](.env.example).

## Running against PostgreSQL with single sign-on

Register the app with your identity provider as a confidential OpenID Connect client, with the redirect address `PUBLIC_URL/auth/callback` and the sign-out address `PUBLIC_URL/?signin=signed_out`. Then copy the settings in [.env.example](.env.example) into your environment, run `npm run build`, and run `npm start -w @military/server`. The server serves the web app and runs the sign-in itself, so the browser never holds a token. API clients can still send bearer tokens.

People who sign in for the first time get no access until an administrator grants it, on the Administration screens: People for clearance and roles, Workspaces for members. The first administrator is the person named in `BOOTSTRAP_ADMIN_SUBJECT`. They hold both system roles and the access set in `BOOTSTRAP_ADMIN_ACCESS`, so they can grant it to others. Nobody can change their own access, so name a second administrator early.

Put TLS in front of the server: the session cookie is sent only over HTTPS, except to `127.0.0.1` and `localhost`.

## Trademarks

This project is independent and is not affiliated with or endorsed by Microsoft or any other company. Product names are used only to describe file compatibility.

## License and responsibility

Licensed under the [Apache License 2.0](LICENSE). You may use, change and redistribute this software, including commercially, under its terms.

The software is provided "as is", without warranties, and the license limits the authors' liability. Anyone who deploys it is responsible for deciding whether it suits their purpose, and for its security, accreditation and compliance with the laws that apply to them, including export controls.
