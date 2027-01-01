# @military/api

The contract of the military.core HTTP API, for servers and clients in any framework.

- `routes`: every REST route, with its method, path, request schemas and response type. `@military/client` sends requests through it and `@military/fastify` serves from it. `@military/api/routes` loads without Zod, for browser code.
- `bodies`, `queries`, `params`: the Zod schemas the server validates requests with. `Body<'createObject'>` is what a client sends.
- Response types (`PlanObject`, `Review`, `PlanView` and the rest), as they arrive over the wire.
- `@military/api/protocol`: the live editing frames and events, header names and the API prefix, with no dependencies, for browser code.

```ts
import type { Body, PlanObject, ResponseOf, RouteInput } from '@military/api';
import { API_PREFIX } from '@military/api/protocol';
import { pathOf, routes } from '@military/api/routes';

pathOf(routes.plan, { params: { id } }); // '/plans/…'
type View = ResponseOf<typeof routes.plan>; // PlanView
```

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
