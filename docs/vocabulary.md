# Vocabulary

An installation's terms are its *vocabulary*:

- its classification levels and their banner colours;
- its built-in item types and their fields;
- the relationship kinds between items;
- its planning processes, and which one new plans follow;
- its kinds of workspace;
- its document templates;
- how times are shown: as date-time groups (`120600ZMAR27`) or in ISO 8601 (`2027-03-12 06:00Z`).

The default is `MILITARY` in `@military/domain`: United States levels, doctrinal item types, MDMP, and the five-paragraph order. You can replace any part of it without forking. Workspaces still add their own item types and processes on top of it.

## Using another vocabulary

### With the app

Write the military vocabulary to a file, edit it, and point the server at it:

```sh
npm run -s vocabulary > vocabulary.json
# edit vocabulary.json
npm run -s vocabulary -- vocabulary.json   # checks it and prints it back
VOCABULARY_FILE=$PWD/vocabulary.json npm start -w @military/server
```

The web app loads the vocabulary from the server (`GET /api/v1/vocabulary`), so it needs no changes. The sample exercise from `npm run seed` is written in military terms, so while `VOCABULARY_FILE` is set the seed creates only an administrator (`admin`, at the highest level) and a workspace of the first kind, for development sign-in.

### With the packages

Pass a vocabulary to `connect`. Every service, and the Fastify plugin, reads its terms from the connection:

```ts
import { connect, migrate } from '@military/core';
import { MILITARY, defineVocabulary } from '@military/domain';

const vocabulary = defineVocabulary({
  ...MILITARY,
  levels: [
    { name: 'OFFICIAL', background: '#1d70b8', color: '#fff' },
    { name: 'OFFICIAL-SENSITIVE', background: '#d4351c', color: '#fff' },
  ],
  workspaceKinds: [{ key: 'agency', label: 'Agency' }, { key: 'incident', label: 'Incident' }],
  dateTime: 'iso',
});
const db = await connect({ url: process.env.DATABASE_URL, vocabulary });
await migrate(db);
```

In a browser, load the server's vocabulary with `loadVocabulary(client)` from `@military/client`, and give it to `MilitaryProvider` from `@military/react`. Components read it with `useVocabulary()`.

`defineVocabulary` checks that the parts fit together and throws a `VocabularyError` listing every problem. For example, a process slot that holds an unknown type, or a template that lists one, is a problem. `vocabularyProblems` returns the same list without throwing.

## What a vocabulary must keep

The application's own code works with some types and relationships, so a vocabulary can change their labels and fields but not remove them:

- **Types** (`REQUIRED_TYPES`): `plan`, and the five kinds of content with editors: `document`, `spreadsheet`, `map`, `decision_matrix` and `course_of_action`.
- **Relationships** (`REQUIRED_RELATIONSHIPS`): `in_plan` and `references`, which the application maintains itself.
- **Templates:** `blank`, the default for new documents.

Some things are not part of the vocabulary, because they are how the application works rather than what it calls things:

- workspace roles (viewer, editor, admin);
- plan roles (owner, reviewer, approver);
- review states and opinions;
- field kinds.

Field kinds include MGRS coordinates and MIL-STD-2525 symbol codes. A vocabulary that has no use for them simply doesn't use those kinds.

## Changing the vocabulary of an existing installation

Levels, workspace kinds and relationship kinds are stored by name. The API refuses to start if the database holds one the vocabulary lacks (`undefinedTerms` in `@military/core` lists them).

This matters most for levels. An item whose level the vocabulary doesn't know ranks above every level, so nobody can read it. A person whose level it doesn't know ranks below every level, so they can read nothing. To rename a level, rename it in the database in the same change, for example `update objects set level = 'OFFICIAL' where level = 'UNCLASSIFIED'` for each table that `undefinedTerms` reports.

Built-in item types and processes follow the same rules as workspace ones:

- a type can gain or retire fields, but not lose them;
- a process can gain or retire steps and slots, but not lose them.

Plans keep a copy of the process they were made with, so changing a process never changes an existing plan.
