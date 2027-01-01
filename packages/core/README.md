# @military/core

The services behind the military.core API, with no web framework. Each takes a database and the person acting, checks their access, does the work and records it in the audit log.

```ts
import { connect, migrate, objects, reviews } from '@military/core';

const db = await connect({ url: process.env.DATABASE_URL }); // PostgreSQL; without a URL, an embedded one for development
await migrate(db);
const item = await objects.getObject(db, actor, id); // "not found" unless the actor may see it
```

Also here: plans and planning processes, review and approval, comments, relationships and impact analysis, exports to Word, Excel, CSV, GeoJSON and KML, and the live editing rooms (`createLive`), which take any WebSocket with the members in `LiveSocket`. Node 24 or later.

Part of military.core, an open source foundation for military planning applications. Licensed under the Apache License 2.0.

**Do not put classified, CUI or otherwise sensitive information in this software.** It enforces markings, but it has not been accredited or independently assessed.
