# @military/client

A client for the military.core API and live editing, for browsers and Node, with no UI framework.

```ts
import { LiveClient, createClient } from '@military/client';
import type { PlanObject } from '@military/api';

const client = createClient({ baseUrl: 'https://plans.example.org', credentials: { kind: 'bearer', token: getToken } });
const items = await client.request<PlanObject[]>('GET', '/objects?limit=50');

const live = new LiveClient({ client });
live.start();
const sheet = live.open(items[0].id); // a Yjs document, kept in step with everyone else editing it
// … sheet.doc, sheet.awareness …
live.close(sheet);
live.stop();
```

`loadVocabulary(client)` fetches the server's levels, item types, relationships and processes, with lookups such as `canAccess`.

Credentials can be the browser's session cookie (the default), a bearer token, or a development user. Refusals throw `RequestError`, with the server's problems per field. Yjs is a peer dependency.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
