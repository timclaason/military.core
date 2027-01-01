# @military/client

A client for the military.core API and live editing, for browsers and Node, with no UI framework.

```ts
import { LiveClient, createClient, routes } from '@military/client';

const client = createClient({ baseUrl: 'https://plans.example.org', credentials: { kind: 'bearer', token: getToken } });
const items = await client.call(routes.objects, { query: { limit: 50 } }); // PlanObject[]

const live = new LiveClient({ client });
live.start();
const sheet = live.open(items[0].id); // a Yjs document, kept in step with everyone else editing it
// … sheet.doc, sheet.awareness …
live.close(sheet);
live.stop();
```

`client.call` takes a route from the table in `@military/api`, so the path parameters, query and body it needs and the response it returns are all typed. `client.request(method, path, body)` reaches paths the table does not list. `client.download(routes.exportArtifact, { params, query })` fetches a file.

`loadVocabulary(client)` fetches the server's levels, item types, relationships and processes, with lookups such as `canAccess`.

Credentials can be the browser's session cookie (the default), a bearer token, or a development user. Refusals throw `RequestError`, with the server's problems per field. Yjs is a peer dependency.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
