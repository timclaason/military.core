# @military/api

The contract of the military.core HTTP API, for servers and clients in any framework.

- `bodies`, `queries`, `params`: the Zod schemas the server validates requests with. `Body<'createObject'>` is what a client sends.
- Response types (`PlanObject`, `Review`, `PlanView` and the rest), as they arrive over the wire.
- `@military/api/protocol`: the live editing frames and events, header names and the API prefix, with no dependencies, for browser code.

```ts
import type { Body, PlanObject } from '@military/api';
import { API_PREFIX } from '@military/api/protocol';
```

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
