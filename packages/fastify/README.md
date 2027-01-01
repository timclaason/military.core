# @military/fastify

The military.core REST API, live editing socket and sign-in as a [Fastify](https://fastify.dev) plugin.

```ts
import { connect, migrate } from '@military/core';
import { militaryApi } from '@military/fastify';
import Fastify from 'fastify';

const db = await connect({ url: process.env.DATABASE_URL });
await migrate(db);
const app = Fastify();
await app.register(militaryApi, { db, auth: { mode: 'oidc', /* … */ } });
```

It adds the API under `/api/v1`, the live editing socket, `/openapi.json` and the sign-in routes. Its validation, errors and rate limit apply only to its own routes, and it uses your `@fastify/websocket` if you have one. Register it without a prefix. Its routes come from the table in `@military/api`. To serve one of them with your own handler, use `handle(api, routes.mapSettings, handler)` inside a prefixed `app.register`: it takes the path, schemas and status from the table, and fails to compile if the handler returns something other than the route's response. Security headers and serving a web app are left to you; the military.core server shows a strict content security policy. Node 24 or later.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
